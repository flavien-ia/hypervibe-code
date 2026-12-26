#!/usr/bin/env node
// test-skill-texts.mjs - What some skills and setup sheets promise in their own text, where no script
// carries it (the corrective 3.4.13, reported in the couture at lot 8, step 8d): the request logs of
// the host's command line 64 in its setup sheet and /optimize pointing to it; the cumulative refunds
// of Stripe in /security; what the email sender asks for today, its account's own signature, the test
// message read in its authentication headers and the contact router left out when it is not wanted
// in /add-email; the relay of the sending domain and the contact router put in place by
// _create-contact-page. The same file in the three harnesses: each checks what its harness ships.
// Reads files only.
//
//   node tests/test-skill-texts.mjs

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
import { startText } from "./_start-texts.mjs";
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const has = (rel) => existsSync(join(ROOT, rel));
// Le nom du dossier du harnais dans la couture : le manifeste d'un harnais d'organisation porte hypervibe-code-enterprise-<h> depuis la 3.5.0.
const HARNESS = JSON.parse(read(".claude-plugin/plugin.json")).name.replace(/^hypervibe-code-enterprise-/, "hypervibe-enterprise-").replace(/^hypervibe-code$/, "hypervibe");

let checks = 0;
let failures = 0;
function check(label, ok) {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}`);
}

// Décision 16 (R7b) : toutes les skills sont en anglais, celles d'Enterprise comprises (R7b-1 : l'administrateur
// et les vingt skills du collaborateur qui portent le nom d'une des siennes ; R7b-2 : les quarante-cinq
// autres). Un motif ne lit donc plus que l'anglais dans une skill ; restent en français les chaînes
// qu'une skill cite telles qu'un script ou un écran les écrit, et les pages DOC.fr.md.

// ── The setup sheets of the modules, the same in every harness ──────────────────────────────────
if (has("scripts/host/providers/vercel/SETUP.md")) {
  const sheet = read("scripts/host/providers/vercel/SETUP.md");
  const logs = sheet.slice(sheet.indexOf("## Request logs {#request-logs}"));
  check("fiche de l'hébergeur : les requêtes lues par `vercel logs requests` (CLI 64), paginées par --next", sheet.includes("## Request logs {#request-logs}") && /`vercel logs requests --json --since <start> --until <end> --limit <n>`/.test(logs) && /--next <the summary's next value>/.test(logs));
  check("... la ligne de résumé laissée de côté, ces journaux réservés aux projets d'une équipe, la forme d'avant la 64 gardée", /summary line that is not a request/.test(logs) && /owned by an organisation/.test(logs) && /Below 64 \(`vercel --version`\)/.test(logs));
}
if (HARNESS === "hypervibe") {
  // hypervibe-learn du 13/11/2026 : collect-env qui sort en erreur ne veut pas dire « l'utilisateur a annulé ».
  const em = read("skills/add-email/SKILL.md");
  check("/add-email : une fenêtre qui sort en erreur n'est pas un non, on attend et on la rouvre", /A window that ends with a non-zero exit is \*\*not\*\* a "no"/.test(em) && /Never conclude that they cancelled and stop/.test(em) && /open the same window again; stop only when they say they give up/.test(em));
  check("... et l'étape Restricted de la fiche est dite à l'utilisateur", /\*\*Restricted\*\*, transactional email only/.test(em));
}
if (has("scripts/email/providers/brevo/SETUP.md")) {
  const sheet = read("scripts/email/providers/brevo/SETUP.md");
  // hypervibe-learn du 13/11/2026 : une clé de projet limitée à l'envoi quand Brevo le permet, et une
  // fenêtre fermée sans la clé n'est pas un refus.
  // Depuis le 22/11/2026, la clé d'un projet est une application d'envoi faite par le harnais ; la clé
  // faite à la main n'est plus que le repli (#project-key-manual), toujours limitée de même.
  const pk = sheet.slice(sheet.indexOf("## A key a person makes, when the application cannot be made {#project-key-manual}"), sheet.indexOf("## A project that holds an API key {#migration}"));
  check("fiche Brevo : la clé faite à la main (le repli) se fait Restricted, l'envoi transactionnel seul, plus ce que le code du projet appelle", pk.length > 0 && /Under \*\*Access\*\*, choose \*\*Restricted\*\*/.test(pk) && /give \*\*Transactional email\*\* its full level and leave every other resource at \*\*None\*\*/.test(pk) && /look for Brevo's calls in `src\/`/.test(pk));
  const app = sheet.slice(sheet.indexOf("## A project's key {#project-key}"), sheet.indexOf("## A key a person makes"));
  check("fiche Brevo : la clé d'un projet est une application d'envoi faite par le harnais, ses deux limites dites, son repli nommé", /sending application/.test(app) && /transactional\.email:write/.test(app) && /keeps working for its hour/.test(app) && /one Brevo account only/.test(app) && /next section/.test(app));
  check("... une fenêtre fermée sans la clé n'est pas un refus : on attend, on la rouvre", /A window\s+that closes without the key[^]*is not a refusal: wait for the\s+person to say the key is ready, and open the same window again/.test(pk));
  check("fiche de l'expéditeur : la signature en deux CNAME lus dans sa réponse, jamais construits, et le DMARC sans lequel il refuse", /\*\*two `CNAME` records\*\*/.test(sheet) && /never build a target name yourself/.test(sheet) && /without which it refuses to authenticate the\s+domain\*\*/.test(sheet));
  check("... le DMARC écrit reste à p=none jusqu'à un essai réussi, et la vérification attend", /stays at `p=none`/.test(sheet) && /verify-domain <domain> --wait/.test(sheet));
  check("... la clé propre au compte : sa section, lue sur les autres domaines, publiée sur demande", sheet.includes("## The account's own signature {#account-key}") && /email\.mjs account-key <domain>/.test(sheet) && /`--publish` writes it/.test(sheet));
}

// ── Cloudflare's token form, as it is since 13/11/2026 ─────────────────────────────────────────
// "Create Custom token", "Get started" and one line per permission with "+ Add more" are gone:
// policies now, one block per scope (Account, Zone, User), each permission found by a search and
// ticked at its level. No recipe of the zone's, the storage's or the clock's sheets, nor of the
// skills that guide a token by hand, may send a person down the old path.
{
  const OLD_PATH = /Create Custom token|→ Custom token|\+ Add more/;
  const where = ["scripts/dns/providers/cloudflare/SETUP.md", "scripts/storage/providers/r2/SETUP.md", "scripts/clock/providers/cloudflare-worker/SETUP.md", "skills/_collect-secret/SKILL.md", "skills/start-hypervibe-code/SKILL.md", "scripts/stack/START.md"].filter(has);
  const old = where.filter((rel) => OLD_PATH.test(read(rel)));
  check(`les recettes de la clé Cloudflare suivent le formulaire par blocs, plus l'ancien chemin (« Create Custom token », « + Add more ») : ${old.join(", ") || "aucune"}`, old.length === 0);
  if (has("scripts/dns/providers/cloudflare/SETUP.md")) {
    const sheet = read("scripts/dns/providers/cloudflare/SETUP.md");
    const token = sheet.slice(sheet.indexOf("{#token}"), sheet.indexOf("\n## ", sheet.indexOf("{#token}")));
    check("fiche de la zone (#token) : à la main, un bloc par portée, la permission cherchée puis cochée à son niveau, le bloc suivant par « + Add new policy »", /Start from scratch \(Custom\)/.test(token) && /Start with an Account policy/.test(token) && /Search for permission groups\.\.\./.test(token) && /\+ Add new policy/.test(token) && /\*\*Zone policy\*\*/.test(token) && /\*\*User policy\*\*/.test(token));
    check("... et la page préremplie nomme ses blocs comme le tableau de bord", /\*\*Zone policy\*\*, \*\*Account policy\*\*, \*\*User policy\*\*/.test(token));
  }
  if (has("scripts/storage/providers/r2/SETUP.md")) {
    const sheet = read("scripts/storage/providers/r2/SETUP.md");
    const org = sheet.slice(sheet.indexOf("{#organisation-project-access}"), sheet.indexOf("\n## ", sheet.indexOf("{#organisation-project-access}")));
    // The sheet is the administrator's since the decision of 19/11/2026, shared by the three harnesses.
    // Décision du 19/11/2026 : cette section faisait créer, pour chaque projet, un jeton de gestion
    // valable sur tout le compte, rangé dans l'espace du projet puis sur le poste du collaborateur.
    check("fiche du stockage (#organisation-project-access) : plus aucun jeton de gestion à créer pour un projet, la portée dite à la source, le bucket créé et réglé par l'administrateur", !/Start with an Account policy/.test(org) && !/permissionGroupKeys/.test(org) && /developers\.cloudflare\.com\/r2\/api\/tokens/.test(org) && /a collaborator's machine never holds one/.test(org) && /the administrator creates the project's bucket and sets it/.test(org));
    check("... et la reprise du jeton déjà remis : relevé, retiré de l'espace du projet, révoqué à la main, puis les postes des collaborateurs", /storage-access\.mjs" handed-out/.test(org) && /storage-access\.mjs" take-back "<project>" --confirm "<project>"/.test(org) && /\*\*Revoke the token itself, by hand\*\*/.test(org) && /\/pull-project-secrets/.test(org));
  }
}

// ── The registrars' sheets, the same in every harness (revue finale, 20/10/2026, 6.9) ───────────
// What a registrar needs before its first call is reached from the keys section: LWS's address,
// Porkbun's access per domain, Namecheap's eligibility. The first switch was refused otherwise.
if (has("scripts/registrar/providers/lws/SETUP.md")) {
  const keysOf = (p) => {
    const s = read(`scripts/registrar/providers/${p}/SETUP.md`);
    return s.slice(s.indexOf("{#keys}"), s.indexOf("\n## ", s.indexOf("{#keys}")));
  };
  check("fiches des registraires : la section des clés mène à ce qu'il faut avant le premier appel (LWS l'adresse, Porkbun l'accès du domaine, Namecheap l'éligibilité) (revue finale 6.9)", /`#address`/.test(keysOf("lws")) && /`#api-access`/.test(keysOf("porkbun")) && /20 domains/.test(keysOf("namecheap")) && /`#by-hand`/.test(keysOf("namecheap")));
}

// ── Every harness: the zone host's entry, worded by its module (lot 8, step 8i) ─────────────────
{
  const upp = read("skills/_update-privacy-policy/SKILL.md");
  check(
    "_update-privacy-policy : l'entrée de l'hébergeur de zone vient de son module, écrite tant qu'il relaie le courrier, et la clé du catalogue a disparu (8i)",
    /dns\/dns\.mjs" subprocessor --apply --domain <d>/.test(upp) && !/^\| `cloudflare` \|/m.test(upp),
  );
}

// ── Every harness: the vault's window never takes a name built on the project's (revue finale, 1.2, 1.M1) ──
// A vault item's name takes letters, digits and _ only, and a project's name has hyphens: the window
// refused `STORAGE_site-vitrine` or `CLOUDFLARE_<project>` before anything was typed. A window named
// after a project takes the name `secret-pipe.mjs item-name` computes, in a variable the text assigns.
{
  const texts = [];
  const visit = (dir) => {
    for (const name of readdirSync(join(ROOT, dir))) {
      const rel = `${dir}/${name}`;
      if (statSync(join(ROOT, rel)).isDirectory()) {
        if (name !== "node_modules" && name !== "tests") visit(rel);
      } else if (/(?:SKILL|SETUP)\.md$/.test(name)) texts.push(rel);
    }
  };
  visit("skills");
  visit("scripts");
  const project = /\$\{?PROJE?C?T\b|<proj|<nom/i;
  const wrong = [];
  let windows = 0;
  for (const rel of texts) {
    const text = read(rel).replace(/\\\r?\n\s*/g, " ");
    for (const m of text.matchAll(/(?:launch\.mjs"?|"\$LAUNCH") add\b[^\n]*?--name "?([^\s"`]+)"?/g)) {
      windows += 1;
      const name = m[1];
      const variable = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(name)?.[1];
      const assigned = variable ? (text.match(new RegExp(`(?:^|\\s)${variable}=\\$\\([^\\n]*`, "m")) ?? [""])[0] : "";
      if (project.test(name) || (project.test(assigned) && !/secret-pipe\.mjs" item-name /.test(assigned))) wrong.push(`${rel}: ${name}`);
    }
  }
  check(`la fenêtre du coffre ne prend jamais un nom bâti sur celui du projet, seulement celui que calcule secret-pipe.mjs item-name (revue finale, 1.2 et 1.M1 ; ${windows} fenêtres lues)${wrong.length ? ` : ${wrong.join(" ; ")}` : ""}`, windows > 0 && wrong.length === 0);
}

// ── Every harness: the verbs a skill writes for the domain's facades exist (revue finale, 6.11) ──
// A verb a facade does not have answers its usage (exit 1), and the guardrail asked first for a
// gesture that then failed: /add-domain of the administrator read a registrar's vault item from
// `registrar.mjs requirements --provider`, which is no verb (the item is in `providers`). Read in
// the fenced blocks and in the inline code alike.
{
  const verbsOf = (rel) => {
    const src = read(rel);
    const set = /const VERBS = new Set\(\[([\s\S]*?)\]\)/.exec(src);
    return new Set(set ? [...set[1].matchAll(/"([a-z-]+)"/g)].map((m) => m[1]) : [...src.matchAll(/case "([a-z-]+)":/g)].map((m) => m[1]));
  };
  const facades = [["DNS", "dns"], ["REGISTRAR", "registrar"], ["EMAIL", "email"]]
    .filter(([, cap]) => has(`scripts/${cap}/${cap}.mjs`))
    .map(([variable, cap]) => ({ cap, verbs: verbsOf(`scripts/${cap}/${cap}.mjs`), re: new RegExp(`(?:node "\\$${variable}"|${cap}/${cap}\\.mjs") ([a-z][a-z-]*)`, "g") }));
  const skills = [];
  for (const name of readdirSync(join(ROOT, "skills"))) {
    if (statSync(join(ROOT, "skills", name)).isDirectory() && has(`skills/${name}/SKILL.md`)) skills.push(`skills/${name}/SKILL.md`);
  }
  const unknown = [];
  let written = 0;
  for (const rel of skills) {
    const text = read(rel);
    for (const f of facades) {
      for (const m of text.matchAll(f.re)) {
        written += 1;
        if (!f.verbs.has(m[1])) unknown.push(`${rel}: ${f.cap}.mjs ${m[1]}`);
      }
    }
  }
  check(`chaque verbe des façades du domaine qu'une skill écrit existe dans sa façade, dans les blocs comme dans le texte (revue finale 6.11 ; ${written} lus)${unknown.length ? ` : ${unknown.join(" ; ")}` : ""}`, written > 0 && unknown.length === 0);
}

// ── The solo ─────────────────────────────────────────────────────────────────────────────────────
if (HARNESS === "hypervibe") {
  const optimize = read("skills/optimize/SKILL.md");
  check("/optimize renvoie à la fiche de l'hébergeur pour ses journaux de requêtes, sans nommer d'hébergeur", /section « Request logs »/.test(optimize) && /host\/host\.mjs" requirements/.test(optimize) && /a sheet without that section/.test(optimize));

  const security = read("skills/security/SKILL.md");
  const k = security.slice(security.indexOf("### 1k"), security.indexOf("### 1l"));
  check("/security 1k : le montant cumulé de charge.refunded, rendu en trop à chaque remboursement partiel", /\*\*Refunds and cumulative amounts\*\*/.test(k) && /`amount_refunded` is the total refunded so far/.test(k) && /🔴 Critical when money or credit is given back/.test(k));
  check("... et la voie juste : l'écart avec ce qui a déjà été rendu, ou chaque remboursement une seule fois", /only the difference with what was already given back/.test(k) && /`refund\.created`/.test(k));

  const email = read("skills/add-email/SKILL.md");
  check("/add-email passe --no-contact-router quand l'envoi n'est pas pour un formulaire, et ne propose pas la page alors", /--no-contact-router/.test(email) && /skipped:no-rate-limit/.test(email));
  check("... vérifie le domaine en attendant que la zone se publie", /verify-domain <domain> --provider <PROVIDER> --wait/.test(email));
  check("... finit par un vrai message, lu dans ses en-têtes d'authentification, et la clé du compte au besoin", /node "\$EMAIL" test <domain> --from/.test(email) && /`dkim=pass` with `header\.d=<domain>`/.test(email) && /account-key <domain>/.test(email));
  check("... et le DMARC reste à p=none jusqu'à cet essai réussi", /stays at `p=none` until this test has passed/.test(email));
  check("... dit où est allée la clé du projet, et jamais « sur le site » quand aucun site n'est relié (8l)", /`filed\.filed`/.test(email) && /`filed\.hostSkipped`/.test(email) && /never say it is on the site/.test(email));

  // Revue finale, 20/10/2026 (6.2, 6.M1) : une valeur changée chez l'hébergeur ne vaut qu'au prochain
  // déploiement ; révoquer l'ancienne clé d'envoi dans le même geste coupait l'envoi du site en ligne.
  const revoking = email.slice(email.indexOf("### Revoking an older key, once the site runs with the new one"), email.indexOf("## Step 4 - "));
  check("/add-email renouvelle la clé du projet en deux temps : rien de révoqué au premier, l'ancienne seulement après le déploiement suivi (revue finale 6.M1)", /\*\*revokes nothing\*\*/.test(email) && revoking.length > 0 && revoking.indexOf("wait-deploy.mjs") > 0 && revoking.indexOf("wait-deploy.mjs") < revoking.indexOf("revoke-project-key") && /Only once the waiter exits 0/.test(revoking));
  check("... et jamais quand la nouvelle n'a pas atteint le site, ni quand le déploiement n'a pas abouti (revue finale 6.2)", /`siteHasIt: false`[^\n]*\*\*revoke nothing\*\*/.test(revoking) && /declined, failed or timed out: \*\*revoke nothing\*\*/.test(revoking));
  // N° 20 du contrôle de la 4.0.0 : pour une clé d'un fournisseur tiers aussi, la nouvelle d'abord, le
  // site en ligne avec elle, l'ancienne supprimée en dernier. Supprimée la première, elle coupait le site.
  {
    const text = read("skills/rotate-secret/SKILL.md");
    const table = text.slice(text.indexOf("Table of known providers:"), text.indexOf("If the pattern matches no known entry"));
    const rows = table.split("\n").filter((l) => /^\| `/.test(l)).map((l) => l.split("|").map((c) => c.trim()));
    const making = /Create|[Rr]oll|Add [Ss]ecret|Generate|new secret/;
    const removesFirst = rows.filter((c) => /🗑|Delete|Disable|Reset Secret|\*\*Now\*\*/.test(c[3] ?? "") || !making.test(c[3] ?? "")).map((c) => c[1]);
    check("/rotate-secret : chaque fournisseur tiers fait la nouvelle clé sans toucher à l'ancienne (n° 20)", rows.length === 6 && removesFirst.length === 0, removesFirst.join(", "));
    check("... et dit à part comment l'ancienne s'en va (n° 20)", rows.length === 6 && rows.every((c) => /Delete|delete|expire/.test(c[4] ?? "")), rows.map((c) => c[4] ?? "?").join(" | "));
    const external = text.slice(text.indexOf("### If Strategy = `external-rotate`"), text.indexOf("### If Strategy = `db-password`"));
    check("... sauf une fuite, où l'ancienne est coupée tout de suite, la personne prévenue de l'interruption (n° 20)", /leaked/.test(external) && /at once/.test(external) && /stops? working|cannot use/.test(external));
    const step7 = text.slice(text.indexOf("## Step 7 - "), text.indexOf("## Step 8 - "));
    const old = step7.slice(step7.indexOf("**For `external-rotate`"));
    check("... et l'ancienne n'est supprimée qu'à l'étape 7, le déploiement prêt et la nouvelle clé vérifiée, jamais après un déploiement refusé ou manqué (n° 20)", step7.includes("**For `external-rotate`") && step7.indexOf("wait-deploy.mjs") < step7.indexOf("**For `external-rotate`") && /exits `0`/.test(old) && /Step 6/.test(old) && /delete nothing/.test(old));
  }
  const rotate = read("skills/rotate-secret/SKILL.md");
  const senderKey = rotate.slice(rotate.indexOf("### If Strategy = `sender-key`"), rotate.indexOf("### If Strategy = `external-rotate`"));
  const step7 = rotate.slice(rotate.indexOf("## Step 7 - "), rotate.indexOf("## Step 8 - "));
  check("/rotate-secret : la clé d'envoi renouvelée sans rien révoquer, l'ancienne révoquée à l'étape 7, une fois CE déploiement prêt (revue finale 6.M1)", /nothing revoked/.test(senderKey) && !/revoked and read back gone/.test(senderKey) && step7.indexOf("wait-deploy.mjs") > 0 && step7.indexOf("wait-deploy.mjs") < step7.indexOf("revoke-project-key") && /\*\*revoke nothing\*\*/.test(step7));

  const contact = read("skills/_create-contact-page/SKILL.md");
  check("_create-contact-page lit le relais du domaine d'envoi par la façade de zone avant de proposer un destinataire", /dns\/dns\.mjs" relay <sender's domain>/.test(contact) && /no default on that domain/.test(contact));
  check("... et pose le routeur de contact s'il manque, par le seul mode qui ne fait que ça", /--contact-router-only/.test(contact));
  // Ce que la page fait d'une adresse relayée (la déconseiller, la redire une fois, puis garder le choix
  // de la personne), et ce qu'en disent les textes de /add-email : ils promettaient « jamais » (revue
  // externe de la 3.4.13).
  check(
    "... déconseille une adresse relayée puis garde le choix de la personne, et /add-email dit la même chose, sans « jamais »",
    /respect their choice/.test(contact) &&
      [read("skills/add-email/DOC.md"), read("skills/add-email/DOC.fr.md")].every((d) => !/never an address your domain only forwards|jamais une adresse que votre domaine/.test(d) && /once more, then keeps it|redit une fois, puis la garde/.test(d)) &&
      !/never an address (?:its domain only relays|relayed)/i.test(email),
  );
  const auditSkill = read("skills/rgpd-audit/SKILL.md");
  check(
    "/rgpd-audit constate le relais du courrier au lieu de le demander, et l'écrit par la façade de zone (8i)",
    /dns\.mjs subprocessor --apply --domain <domain>/.test(auditSkill) && /zoneUnread/.test(auditSkill) && !/reçoit-il des emails redirigés/.test(auditSkill),
  );
}

// ── The administrator ────────────────────────────────────────────────────────────────────────────
// ── The solo: the domain, the sending, the audit (revue finale, 20/10/2026) ──────────────────────
if (HARNESS === "hypervibe") {
  const domain = read("skills/add-domain/SKILL.md");
  const d3 = domain.slice(domain.indexOf("### 3.d"), domain.indexOf("## Step 4 - "));
  check("/add-domain 3.d : put-record reçoit l'apex de cut, jamais le nom (revue finale 6.4)", /put-record <apex> --replace --provider <its provider>/.test(d3) && !/put-record <domain>/.test(domain));
  const gsc = read("skills/gsc/SKILL.md");
  check("/gsc 2.2 : put-record reçoit l'apex, l'enregistrement garde le nom du site (revue finale 6.4)", /put-record <apex> --provider <servedBy\.provider>/.test(gsc) && !/put-record <domain>/.test(gsc));
  const c3 = domain.slice(domain.indexOf("### 3.c"), domain.indexOf("### 3.d"));
  check("/add-domain 3.c : un code 4 avec des serveurs de noms lus en 3.b n'est jamais « non enregistré », le registraire se demande (revue finale 6.14)", /When 3\.b read nameservers for it[^\n]*\*\*never say it is not\*\*/.test(c3) && /ask the user who their registrar is/.test(c3));
  const s6 = domain.slice(domain.indexOf("## Step 6 - "), domain.indexOf("## Step 7 - "));
  check("/add-domain 6 : le code 4, une procedure montrée, jamais « rien à moitié » sans relire, pending relu puis à la main (revue finale 6.9, 6.10)", /\*\*Exit 4\*\*/.test(s6) && /names a `procedure`/.test(s6) && !/nothing was half-done/.test(s6) && /\*\*Never say that nothing changed\*\*/.test(s6) && /read it again a few minutes later/.test(s6) && /after an hour/.test(s6));
  check("/add-domain 11.3 : l'adresse d'un autre projet lue et dite, comme chez l'administrateur (revue finale 6.42)", /for \(const o of r\.others \|\| \[\]\) console\.log\('other:' \+ o\);/.test(domain) && /CF_WORKER_OTHER=<path>\|<address>/.test(domain));
  check("/new-email-address : un nom sous un autre domaine n'agit jamais sur la zone parente (revue finale 6.16)", /\*\*If `zone\.name` is not `<domain>` itself\*\*/.test(read("skills/new-email-address/SKILL.md")));
  const email = read("skills/add-email/SKILL.md");
  check("/add-email, un DNS gardé ailleurs : add-domain donne les enregistrements, publish-records sauté (revue finale 6.5)", /`zone: null`, or exit 7/.test(email) && /\*\*skip `publish-records`\*\*/.test(email));
  check("/add-email, l'adresse de l'étape 2 gardée : l'expéditeur créé et relu (revue finale 6.18)", /### 1 - Leave it\n[\s\S]*?add-sender --address <the Step 2 address>/.test(email));
  const audit = read("skills/rgpd-audit/SKILL.md");
  check("/rgpd-audit : une clé de moduleSupplied jamais par --add, le stockage sans résidence par sa façade (revue finale 6.27)", /\*\*A key of `moduleSupplied` is never added with `--add`\*\*/.test(audit) && !/use `--add <key>` and say/.test(audit) && /without `--residency`/.test(audit));
  check("/optimize ne renvoie plus à un fichier retiré (revue finale 6.47)", !/quotas-limits\.json/.test(read("skills/optimize/SKILL.md")));
}

if (HARNESS === "hypervibe-enterprise-admin") {
  // Revue finale, 20/10/2026 : le domaine, chez l'administrateur (en anglais depuis R7b-1, décision 16).
  const domain = read("skills/add-domain/SKILL.md");
  const d3 = domain.slice(domain.indexOf("### 3.d"), domain.indexOf("## Step 4 - "));
  check("/add-domain 3.d : put-record reçoit l'apex de cut, jamais le nom (revue finale 6.4)", /put-record <apex> --replace --provider <its provider>/.test(d3) && !/put-record "\$DOMAIN"/.test(domain));
  const gsc = read("skills/gsc/SKILL.md");
  check("/gsc 2.2 : put-record reçoit l'apex (revue finale 6.4)", /put-record <apex> --provider <servedBy\.provider>/.test(gsc) && !/put-record <domain>/.test(gsc));
  const c3 = domain.slice(domain.indexOf("### 3.c"), domain.indexOf("### 3.d"));
  check("/add-domain 3.c : un code 4 avec des serveurs de noms n'est jamais « non enregistré » (revue finale 6.14)", /When 3\.b read nameservers for it[^\n]*\*\*never say it is not\*\*/.test(c3) && /ask the admin who their registrar is/.test(c3));
  const s6 = domain.slice(domain.indexOf("## Step 6 - "), domain.indexOf("## Step 7 - "));
  check("/add-domain 6 : le code 4, une procedure montrée, jamais « rien à moitié » sans relire, pending relu puis à la main (revue finale 6.9, 6.10)", /\*\*Exit 4\*\*/.test(s6) && /names a `procedure`/.test(s6) && !/nothing was half-done/.test(s6) && /\*\*Never say that nothing changed\*\*/.test(s6) && /read it again a few minutes later/.test(s6) && /after an hour/.test(s6));
  check("/new-email-address : un nom sous un autre domaine n'agit jamais sur la zone parente (revue finale 6.16)", /\*\*If `zone\.name` is not `<domain>` itself\*\*/.test(read("skills/new-email-address/SKILL.md")));
}

if (HARNESS === "hypervibe-enterprise-admin") {
  const email = read("skills/add-email/SKILL.md");
  check("/add-email vérifie le domaine en attendant que la zone se publie", /verify-domain <domain> --provider <PROVIDER> --wait/.test(email));
  check("... finit par un vrai message, lu dans ses en-têtes d'authentification, et la clé du compte au besoin", /email\.mjs" test <domain> --from/.test(email) && /`dkim=pass` with `header\.d=<domain>`/.test(email) && /account-key <domain>/.test(email));
  check("... et le DMARC reste à p=none jusqu'à cet essai réussi", /stays at `p=none` until this test has passed/.test(email));
  // Revue finale, 20/10/2026 (6.2, 6.M1) : le renouvellement en deux temps chez l'administrateur.
  const renewal = email.slice(email.indexOf("- **Exit 5**"), email.indexOf("- **Exit 6**"));
  check("/add-email renouvelle la clé du projet en deux temps : --rotate ne révoque rien, revoke-email-key après le déploiement suivi (revue finale 6.M1)", /\*\*nothing is revoked\*\*/.test(renewal) && renewal.indexOf('host.mjs" wait --id') > 0 && renewal.indexOf('host.mjs" wait --id') < renewal.indexOf("revoke-email-key") && /`wait` exits 0/.test(renewal));
  check("... et jamais quand la nouvelle n'a pas atteint le site ou que le déploiement n'a pas abouti (revue finale 6.2)", /`siteHasIt: false`[^\n]*\*\*nothing is revoked\*\*/.test(renewal));
}

// ── The collaborator ─────────────────────────────────────────────────────────────────────────────
// hypervibe-learn du 13/11/2026 : un PUT sans corps ni Content-Length reçoit 411 de Google, et le
// 403 qui suit sur le sitemap passe pour un manque de droits. /gsc vit chez le solo et l'administrateur.
if (HARNESS !== "hypervibe-enterprise-collab") {
  const gscPut = read("skills/gsc/SKILL.md");
  const puts = gscPut.split("\n").filter((l) => /curl [^\n]*-X PUT "https:\/\/www\.googleapis\.com\/webmasters\/v3\/sites\//.test(l));
  check("/gsc : les deux PUT (ajout du site, sitemap) portent Content-Length: 0", puts.length === 2 && puts.every((l) => /-H "Content-Length: 0" -X PUT/.test(l)), puts.join(" | "));
  check("/gsc : le piège dit (411 = Content-Length absent ; un 403 juste après = l'ajout a échoué, pas un droit)", /\*\*411 Length Required\*\*/.test(gscPut) && /A 403 on the sitemap right after it does not mean a missing right: the property was never added/.test(gscPut));
}

if (HARNESS === "hypervibe-enterprise-collab") {
  const security = read("skills/security/SKILL.md");
  const k = security.slice(security.indexOf("### 1k"), security.indexOf("### 1l"));
  check("/security 1k : le montant cumulé de charge.refunded, rendu en trop à chaque remboursement partiel", /\*\*Refunds and cumulative amounts\*\*/.test(k) && /`amount_refunded` is the total refunded so far/.test(k) && /🔴 Critical when money or credit is given back/.test(k));
  check("... et la voie juste : l'écart avec ce qui a déjà été rendu, ou chaque remboursement une seule fois", /only the difference with what was already given back/.test(k) && /`refund\.created`/.test(k));

  const email = read("skills/add-email/SKILL.md");
  check("/add-email passe --no-contact-router quand l'envoi n'est pas pour un formulaire, et ne propose pas la page alors", /--no-contact-router/.test(email) && /skipped:no-rate-limit/.test(email));

  const contact = read("skills/_create-contact-page/SKILL.md");
  check("_create-contact-page lit le relais du domaine d'envoi par la façade de zone avant de proposer un destinataire", /dns\/dns\.mjs" relay <sender's domain>/.test(contact) && /no default on that domain/.test(contact));
  check("... et pose le routeur de contact s'il manque, par le seul mode qui ne fait que ça", /--contact-router-only/.test(contact));
  // Comme au solo (3.4.13).
  check(
    "... déconseille une adresse relayée puis garde le choix de la personne, et /add-email dit la même chose, sans « jamais »",
    /respect their choice/.test(contact) &&
      [read("skills/add-email/DOC.md"), read("skills/add-email/DOC.fr.md")].every((d) => !/never an address your domain only forwards|jamais une adresse que votre domaine/.test(d) && /once more, then keeps it|redit une fois, puis la garde/.test(d)) &&
      !/never an address (?:its domain only relays|relayed)/i.test(email),
  );
  const auditSkill = read("skills/rgpd-audit/SKILL.md");
  check(
    "/rgpd-audit constate le relais du courrier au lieu de le demander, et l'écrit par la façade de zone (8i)",
    /dns\.mjs subprocessor --apply --domain <domain>/.test(auditSkill) && /zoneUnread/.test(auditSkill) && !/reçoit-il des emails redirigés|does it receive (?:redirected|forwarded) emails/i.test(auditSkill),
  );
}

if (HARNESS === "hypervibe-enterprise-collab") {
  // Revue finale, 20/10/2026 (6.27, 6.3) : le registre, et la base de ce poste.
  const audit = read("skills/rgpd-audit/SKILL.md");
  check("/rgpd-audit : une clé de moduleSupplied jamais par --add, le stockage sans résidence par sa façade (revue finale 6.27)", /\*\*A key of `moduleSupplied` is never added with `--add`\*\*/.test(audit) && !/use `--add <key>` and say/.test(audit) && /without `--residency`/.test(audit));
  const sau = read("skills/_setup-auth-users/SKILL.md");
  check("_setup-auth-users : jamais de poussée du schéma à la main hors de la base d'essai (revue finale 6.3)", !/npx drizzle-kit push --force` (?:à la main|by hand)/.test(sau) && /not your sandbox/.test(sau) && /HYPERVIBE_DB_TARGET=sandbox/.test(sau));
}

// ── Revue finale, 20/10/2026 : les mauvais résultats du domaine et de l'envoi (R1b) ─────────────
if (HARNESS === "hypervibe") {
  const domain = read("skills/add-domain/SKILL.md");
  const a7 = domain.slice(domain.indexOf("### 7.a"), domain.indexOf("### 7.b"));
  check("/add-domain 7.a : un refus qui porte `removed` dit tout de suite que le nom ne répond plus, et le manifeste suivi (revue finale 6.20)", /`removed` in a refusal/.test(a7) && /\*\*the name answers nothing until the refused record \(`record`\) is written\*\*/.test(a7));
  const start = startText(ROOT);
  check("/start : une clé de zone dont les droits n'ont pas pu être essayés (aucune zone) n'est jamais dite « avec ses droits » (revue finale 6.21)", /`signedIn: true`, `missing` and `untried` empty → ✅ <service> ready/.test(start) && /`untried` not empty → the account has no zone yet[^\n]*\*\*Never say "with its rights" then\*\*/.test(start));
  const nea = read("skills/new-email-address/SKILL.md");
  check("/new-email-address inscrit l'attrape-tout comme tel (catchAll=true), lu ensuite sur sa propre entrée (revue finale 6.15)", /--name "\*@<domain>" --field zone=<domain> --field catchAll=true/.test(nea) && !/a catch-all has none, record it by its address alone/.test(nea));
  const del = read("skills/delete-project/SKILL.md");
  check("/delete-project : une clé d'envoi faite à la main est dite, à supprimer dans le tableau de bord du service, en 2.1e et en 4.2 (revue finale 6.23)", /\*\*A sending key made by hand\*\* is in no manifest/.test(del) && /`projectKey\.level` as `dedicated`/.test(del) && /email\.mjs snapshot --project-dir/.test(del) && /7\. \*\*The sending key made by hand\*\*/.test(del));
  check("... l'attrape-tout listé et éteint quand on le nomme, une clé non lue dite (revue finale 6.15, 6.30)", /An entry with `catchAll: true` is the domain's catch-all/.test(del) && /A key with `found: null` could not be read at its sender/.test(del));
  const d3 = domain.slice(domain.indexOf("### 3.d"), domain.indexOf("## Step 4 - "));
  const gscText = read("skills/gsc/SKILL.md");
  check("/add-domain 3.d et /gsc 2.1 : un code 4 de la zone (un autre compte) se traite comme un DNS gardé ailleurs, jamais une bascule (revue finale 6.12)", /\*\*Exit 4\*\* \(no zone of the account serves it[^\n]*as `servedBy: null` below, the records dictated/.test(d3) && /\*\*Exit 4\*\* \(no zone of the account serves the domain[^\n]*as 2\.3/.test(gscText) && !/`\/add-domain` first\)/.test(gscText));
  check("/add-domain 3.d : la suite de l'étape 8 dite pour un nom sous un domaine, sans www ni ligne du registraire (revue finale 6.17)", /\*\*variant for a name under a domain\*\*/.test(d3) && /never `www\.<the name>` \(it was never attached\)/.test(d3) && /For a name under a domain \(from 3\.d\), the first line alone/.test(domain) && /For a name under a domain \(from 3\.d\), the variant written there/.test(domain));
  check("/add-domain 3.d et /gsc 2.2 : ce que le registraire écrit entre au manifeste du projet, et /delete-project le dit (revue finale 6.34)", /put-record <apex> --replace --provider <its provider> --purpose site --project-dir "<WEB_DIR>"/.test(d3) && /put-record <apex> --provider <servedBy\.provider> --purpose verification --project-dir/.test(gscText) && /`at: "registrar:<provider>"`/.test(del));
  const mailText = read("skills/add-email/SKILL.md");
  const revokingText = mailText.slice(mailText.indexOf("### Revoking an older key, once the site runs with the new one"), mailText.indexOf("## Step 4 - "));
  const rotateText = read("skills/rotate-secret/SKILL.md");
  check("/add-email et /rotate-secret : ce que répond une révocation, une clé faite puis non relue, un manifeste non tenu (revue finale 6.32)", /Its answer: `revoked: true`[^\n]*An error: the key is \*\*still valid\*\*/.test(revokingText) && /\*\*Exit 1 with a `keyId`\*\*/.test(mailText) && /`manifest` other than `recorded`/.test(mailText) && /An error: the key is \*\*still valid\*\*/.test(rotateText.slice(rotateText.indexOf("## Step 7 - "), rotateText.indexOf("## Step 8 - "))));
  const addAuth = read("skills/add-auth/SKILL.md");
  check("/add-auth : la réinitialisation seulement quand la clé ET le code d'envoi sont en place (`ok` et `wired`) (revue finale 6.8)", /\| 4 \| `_check-deps email` ; `ok` AND `wired`/.test(addAuth) && /the reset only when it answers `ok` AND `wired`/.test(addAuth) && !/`_check-deps email` ; if OK, UPGRADE/.test(addAuth));
  const authDocs = [read("skills/add-auth/DOC.md"), read("skills/add-auth/DOC.fr.md")].join("\n");
  check("/add-auth, ses pages : le mot de passe admin est choisi par la personne dans la fenêtre, jamais « montré une fois », ni généré, ni dans un fichier (décision du 20/11/2026)", !/only once|une seule fois|not stored anywhere in plaintext|stocké nulle part en clair|delete the file|supprimez le fichier|downloads folder|dossier de téléchargements/.test(authDocs) && /Claude cannot see/.test(authDocs) && /que Claude ne voit pas/.test(authDocs));
  const sauText = read("skills/_setup-auth-users/SKILL.md");
  check("_setup-auth-users : AUTH_SECRET repoussé par la commande du script, jamais cherché dans un journal (revue finale 6.35)", !/visible in the logs/.test(sauText) && /grep '\^AUTH_SECRET=' \.env \| node <push-env-vars\.mjs> --target=all --stdin/.test(sauText));
  check("le mot de passe admin n'est plus écrit dans aucun fichier : aucune skill ne donne son chemin ni ne parle d'un dossier synchronisé (décision du 20/11/2026)", !/credentialsNote|credentialsFile/.test(read("skills/_setup-auth-admin/SKILL.md")) && !/its `note` when there is one/.test(addAuth) && !/downloads folder is kept by a sync tool/.test(read("skills/rotate-secret/SKILL.md")));
  // R1b solo : fin
}
if (HARNESS === "hypervibe-enterprise-admin") {
  const domain = read("skills/add-domain/SKILL.md");
  const a7 = domain.slice(domain.indexOf("### 7.a"), domain.indexOf("### 7.b"));
  check("/add-domain 7.a : un refus qui porte `removed` dit tout de suite que le nom ne répond plus (revue finale 6.20)", /`removed` in a refusal/.test(a7) && /\*\*the name answers nothing until the refused record \(`record`\) is written\*\*/.test(a7));
  const start = startText(ROOT);
  check("/start : une clé de zone dont les droits n'ont pas pu être essayés (aucune zone) n'est jamais dite « avec ses droits » (revue finale 6.21)", /`signedIn: true`, `missing` and `untried` empty → ✅ <service> ready/.test(start) && /`untried` not empty → the account has no zone yet[^\n]*\*\*Never say "with its rights" then\*\*/.test(start));
  const nea = read("skills/new-email-address/SKILL.md");
  check("/new-email-address inscrit l'attrape-tout comme tel (catchAll=true), lu ensuite sur sa propre entrée (revue finale 6.15)", /--name "\*@<domain>" --field zone=<domain> --field catchAll=true/.test(nea) && !/a catch-all has none, record it by its address alone/.test(nea));
  const del = read("skills/delete-project/SKILL.md");
  check("/delete-project : l'attrape-tout listé et éteint quand on le nomme, une clé non lue dite et révoquée à la main (revue finale 6.15, 6.30)", /An entry with `catchAll: true` is the domain's catch-all/.test(del) && /A key with `found: null` could not be read at the sender/.test(del) && /`partial` or `failed` → the cause of each key/.test(del));
  const d3 = domain.slice(domain.indexOf("### 3.d"), domain.indexOf("## Step 4 - "));
  const gscText = read("skills/gsc/SKILL.md");
  check("/add-domain 3.d et /gsc 2.1 : un code 4 de la zone (un autre compte) se traite comme un DNS gardé ailleurs, jamais une bascule (revue finale 6.12)", /\*\*Exit 4\*\* \(no zone of the organisation serves it[^\n]*as `servedBy: null` below, the records dictated/.test(d3) && /\*\*Exit 4\*\* \(no zone of the organisation serves the domain[^\n]*as 2\.3/.test(gscText) && !/`\/add-domain` first\)/.test(gscText));
  check("/add-domain 3.d : la suite de l'étape 8 dite pour un nom sous un domaine, sans www ni ligne du registrar (revue finale 6.17)", /\*\*variant for a name under a domain\*\*/.test(d3) && /never `www\.<the name>` \(it was never attached\)/.test(d3) && /For a name under a domain \(from 3\.d\), the first line alone/.test(domain) && /that of 3\.d, the name alone, never `www`/.test(domain));
  check("/add-domain 3.d et /gsc 2.2 : ce que le registrar écrit entre au manifeste du projet, et /delete-project le dit (revue finale 6.34)", /put-record <apex> --replace --provider <its provider> --purpose site --project-dir "\$\{WEB_DIR:-\$HOME\}"/.test(d3) && /put-record <apex> --provider <servedBy\.provider> --purpose verification --project-dir/.test(gscText) && /`at: "registrar:<provider>"`/.test(del));
  check("/add-email, la conclusion : une clé faite à la main n'est jamais dite « ne sert qu'à envoyer » sans condition (revue finale 6.43)", /it can only send, and only for this project \*\(a key made by hand, at a sender that cannot limit it: it opens the whole sender account/.test(read("skills/add-email/SKILL.md")));
  const offboard = read("skills/offboard-collab/SKILL.md");
  check("/offboard-collab : une adresse qui passe à une autre boîte par /new-email-address, sans rien retirer avant (revue finale 6.24)", /\*\*without removing anything first\*\*/.test(offboard) && !/remove the old rule first/.test(offboard));
  // R1b administrateur : fin
}
if (HARNESS === "hypervibe-enterprise-collab") {
  const mailText = read("skills/add-email/SKILL.md");
  const docs = [read("skills/add-email/DOC.fr.md"), read("skills/add-email/DOC.md")].join("\n");
  check("/add-email : `kept` dit des noms de variables, jamais l'adresse (revue finale 6.43)", /`kept` names the sender variables the project already holds/.test(mailText) && !/`kept` gives the address and the name/.test(mailText));
  check("... et « limitée à l'envoi » n'est jamais dit sans condition, ni dans la skill, ni dans ses pages, ni dans /rotate-secret (revue finale 6.43)", !/\*\*a key of its own, limited to sending\*\*/.test(mailText) && /limited to sending where the sender can/.test(mailText) && !/Your key, limited to sending/.test(mailText) && !/sa propre clé, limitée à l’envoi : elle ne donne/.test(docs) && !/its own key, limited to sending: it opens neither/.test(docs) && /ouvre tout le compte d’envoi/.test(docs) && /opens the whole sending account/.test(docs) && /the project's own, and limited to sending where the sender can/.test(read("skills/rotate-secret/SKILL.md")));
  const addAuth = read("skills/add-auth/SKILL.md");
  check("/add-auth : la réinitialisation seulement quand la clé ET le code d'envoi sont en place (`ok` et `wired`) (revue finale 6.8)", /\| 4 \| `_check-deps email` ; `ok` AND `wired`/.test(addAuth) && /the reset only when it answers `ok` AND `wired`/.test(addAuth) && !/`_check-deps email` ; (?:si OK, Section|if OK, (?:UPGRADE|Section))/.test(addAuth));
  const authDocs = [read("skills/add-auth/DOC.md"), read("skills/add-auth/DOC.fr.md")].join("\n");
  check("/add-auth, ses pages : le mot de passe du site en ligne est choisi par la personne, jamais « montré une fois » ni dans un fichier (décision du 20/11/2026)", !/shown to you once|appears only once|une seule fois|Nothing keeps it in plain text|Rien ne le conserve en clair|delete the file|supprimez le fichier|downloads folder|dossier de téléchargements/.test(authDocs) && /Claude cannot see/.test(authDocs) && /que Claude ne voit pas/.test(authDocs));
  const sauText = read("skills/_setup-auth-users/SKILL.md");
  check("_setup-auth-users : AUTH_SECRET repoussé par la commande du script, jamais cherché dans un journal (revue finale 6.35)", !/visible dans les logs|visible in the logs/.test(sauText) && /grep '\^AUTH_SECRET=' \.env \| node <push-env-vars\.mjs> --target=all --stdin/.test(sauText));
  check("le mot de passe admin n'est plus écrit dans aucun fichier : aucune skill ne donne son chemin (décision du 20/11/2026)", !/credentialsNote|credentialsFile/.test(read("skills/_setup-auth-admin/SKILL.md")) && !/its `note` when there is one/.test(addAuth));
  check("_create-contact-page : le destinataire écrit dans le dossier du site, comme au solo (revue finale 6.38)", /cd "<WEB_DIR>" && node "\$\{CLAUDE_SKILL_DIR\}\/\.\.\/\.\.\/scripts\/push-env-vars\.mjs" "CONTACT_RECIPIENT_EMAIL=\$RECIPIENT"/.test(read("skills/_create-contact-page/SKILL.md")));
  // R1b collaborateur : fin
}

// ── R1c (passe avant le lot 9, 21/10/2026) : les mauvais résultats du coffre et le confort des zones 6 et 1 ──
{
  const ensure = read("skills/_ensure-vault/SKILL.md");
  const getSecret = read("skills/_get-secret/SKILL.md");
  const auto = getSecret.slice(getSecret.indexOf("## Auto-unlock"), getSecret.indexOf("\n## ", getSecret.indexOf("## Auto-unlock")));
  check("_ensure-vault et _get-secret : sur un coffre fermé, `account` est lu avant toute fenêtre, et un coffre jamais configuré mène à sa mise en place, jamais à la fenêtre (revue finale 1.8)", ensure.includes('node "$VAULT" account') && ensure.indexOf('node "$VAULT" account') < ensure.indexOf('launch.mjs" unlock') && /`"signedIn": false`/.test(ensure) && !/Empty output/.test(ensure) && /`node "\$VAULT" account`[^\n]*`"signedIn": false`/.test(auto));
  check("_ensure-vault ne cite aucun script absent de son harnais (revue finale 1.M5)", !/readUserEnv/.test(ensure) || has("scripts/_read-user-env.mjs"));
}
if (HARNESS !== "hypervibe") {
  // Revue finale 1.13 : la clé de licence n'est jamais passée en argument (règle 2 du contrat du coffre).
  const skillFiles = readdirSync(join(ROOT, "skills")).filter((d) => has(`skills/${d}/SKILL.md`)).map((d) => `skills/${d}/SKILL.md`);
  const inArgument = skillFiles.filter((f) => /license\.mjs" activate --key "\$/.test(read(f)));
  check("aucune skill ne passe la clé de licence en argument : elle arrive par l'entrée standard (revue finale 1.13)", inArgument.length === 0 && /vault\.mjs" get HYPERVIBE_LICENSE license_key 2>\/dev\/null \| node "[^"]*license\.mjs" activate --key-stdin/.test(read("skills/start/SKILL.md")));
}
if (has("skills/add-domain/SKILL.md")) {
  // B4 de l'inventaire du banc : `--replace` seulement après un refus qui nomme des `conflicts`, sur la parole de la personne.
  const ad = read("skills/add-domain/SKILL.md");
  const ad7a = ad.slice(ad.indexOf("### 7.a"), ad.indexOf("### 7.b"));
  const step10 = ad.slice(ad.search(/## Step 10/), ad.search(/## Step 11 /));
  check("/add-domain, étape 10 : proposer sur `how: \"project\"`, demander sur `ambiguous`, rien sur le seul choix de la machine ; 11.3 dit `kept` (revue finale 6.42)", /`how: "project"`/.test(step10) && /`ambiguous: true`/.test(step10) && /`how: "organisation"`/.test(step10) && !/If it names a `provider`/.test(step10) && /`kept` not empty/.test(ad));
  check("/add-domain 7.a : la zone écrite d'abord sans --replace, qui ne suit qu'un refus nommant des `conflicts`, avec l'accord de la personne (B4)", !/put [^\n]*--replace --purpose site/.test(ad) && /`conflicts`/.test(ad7a) && /run the same command again with `--replace`/.test(ad7a));
}
if (has("scripts/delete-project/_zone.mjs")) {
  // C2 : l'enregistrement d'un registraire se lit et se retire sans l'hébergeur de zone ; la skill le dit.
  check("/delete-project : l'enregistrement d'un registraire lu, listé et retiré sur un poste sans clé de zone, et `dns.note` dit (C2)", /`dns\.note`/.test(read("skills/delete-project/SKILL.md")));
}
if (has("scripts/setup-2fa.mjs")) {
  // Revue finale 6.41 : la graine TOTP jamais dans un fichier tant qu'un coffre existe sur ce poste ; tenu
  // par la lecture du script, qui ne se joue pas sans l'outil du coffre ni pnpm (comme 6.7 en R1a).
  const twofa = read("scripts/setup-2fa.mjs");
  const preflight2fa = twofa.slice(twofa.indexOf("async function preflight()"), twofa.indexOf("async function installDeps()"));
  const store2fa = twofa.slice(twofa.indexOf("async function storeSecrets()"), twofa.indexOf("async function pushEnvVars()"));
  check("setup-2fa : un coffre fermé arrête le pré-vol, le coffre reçoit la graine avant le code et le QR, le fichier seulement sans aucun coffre, dans la langue du harnais (revue finale 6.41)",
    /"generateBackupCodes", "storeSecrets", "writeCode"/.test(twofa) && twofa.indexOf('await step("storeSecrets"') < twofa.indexOf('await step("writeCode"')
    && /vaultState = sessionStatus\(\);\s*opened = vaultState === "unlocked"/.test(preflight2fa) && /if \(vaultState === "unresponsive"\) \{\s*fail\("The vault's tool did not answer in time\. The vault is not closed/.test(preflight2fa) && /vaultAccount\(\)\?\.signedIn/.test(preflight2fa) && /if \(signedIn !== false\) \{\s*fail\("The vault is closed/.test(preflight2fa)
    && /if \(!state\.noVault\) \{\s*try \{\s*const action = putItem\(/.test(store2fa) && store2fa.indexOf("putItem(") < store2fa.indexOf("QRCode.toFile") && /fail\(`The vault refused the 2FA secret/.test(store2fa) && /if \(state\.noVault\) \{\s*const secretsPath/.test(store2fa)
    && /const FR = \/\^hypervibe-\(\?:code-enterprise\|enterprise\|team\)-\/\.test\(HARNESS\);/.test(twofa) && !/Cle TOTP/.test(twofa));
  const skill2fa = read("skills/_setup-2fa-admin/SKILL.md");
  check("_setup-2fa-admin : plus de « repli non bloquant » quand le coffre est fermé (revue finale 6.41)", !/falls back \(gitignored file\), non-blocking|repli \(fichier gitignoré\), non bloquant/.test(skill2fa) && /no vault on this machine/i.test(skill2fa));
}
if (has("skills/add-auth/SKILL.md")) {
  // Revue finale 6.M4 : le courriel de réinitialisation est en français dans les deux modules ; la skill
  // qui pose le routeur le traduit quand les pages du projet sont dans une autre langue.
  const marked = ["brevo", "resend"].every((p) => /The email is written in French: the skill that writes this router translates its subject/.test(read(`scripts/email/providers/${p}/templates/auth-router-with-reset.ts`)));
  const told = [read("skills/add-auth/SKILL.md"), read("skills/_setup-auth-users/SKILL.md")].every((t) => /written in French[^\n]*translate those three strings/.test(t));
  check("le courriel de réinitialisation repéré dans les gabarits, et traduit par la skill qui les pose quand le projet parle une autre langue (revue finale 6.M4)", marked && told);
}
{
  // Revue finale 6.46 : des pages et des fiches qui décrivaient un comportement absent.
  const fiches = ["godaddy", "infomaniak", "ionos", "namecheap", "squarespace"].filter((p) => has(`scripts/registrar/providers/${p}/SETUP.md`));
  check("fiches des registraires : plus de « the skill reads the name in public DNS », c'est l'hébergeur du site qui vérifie le nom (revue finale 6.46)", fiches.length === 5 && fiches.every((p) => !/the skill reads the name in public DNS/.test(read(`scripts/registrar/providers/${p}/SETUP.md`))));
  const startDocs = ["skills/start-hypervibe-code/DOC.md", "skills/start-hypervibe-code/DOC.fr.md"].filter(has).map(read).join("\n");
  check("/start, ses pages : ni Wrangler ni l'outil Cloudflare dits connectés ou installés (revue finale 6.46)", !/Wrangler \(Cloudflare\)|and Cloudflare one after another|et à Cloudflare l'un après l'autre|Cloudflare tool installed|outil Cloudflare install/.test(startDocs));
  const relayTexts = ["skills/_update-privacy-policy/SKILL.md", "skills/new-email-address/SKILL.md", "skills/rgpd-audit/DOC.md", "skills/rgpd-audit/DOC.fr.md"].filter(has).map(read).join("\n");
  check("le relais du courrier : l'audit le lit en DNS public, il ne pose plus la question (revue finale 6.46)", !/which asks the question|la commande pose la question|asks the question once, in everyday language, and will never|pose la question une seule fois, en langage courant, et ne la reposera/.test(relayTexts));
  if (has("skills/add-domain/DOC.md")) {
    const adDocs = ["skills/add-domain/DOC.md", "skills/add-domain/DOC.fr.md"].filter(has).map(read).join("\n");
    check("/add-domain, ses pages : ni « relu en DNS public », ni une procédure DNSSEC « en main » qu'aucune fiche ne porte (revue finale 6.46)", !/then read back in public DNS|puis relu dans le DNS public|procedure in hand|procédure à l'appui/.test(adDocs));
  }
}
{
  // Revue finale 6.47 : des renvois vers ce qui n'existe pas (la part qui n'est pas une régression).
  check("la façade de l'envoi renvoie à /add-email de l'administrateur pour la clé d'un projet, jamais à /new-project (revue finale 6.47)", !/administrator's \/new-project/.test(read("scripts/email/email.mjs")));
  if (HARNESS === "hypervibe") check("_update-privacy-policy ne cite plus add-agent, qui n'existe pas ; /rgpd-audit ne renvoie plus à un CLAUDE.md global que le plugin ne livre pas (revue finale 6.47)", !/\badd-agent\b(?!-)/.test(read("skills/_update-privacy-policy/SKILL.md")) && !/global CLAUDE\.md \(section/.test(read("skills/rgpd-audit/SKILL.md")) && /String\.fromCodePoint/.test(read("skills/rgpd-audit/SKILL.md")));
  if (HARNESS === "hypervibe-enterprise-admin") {
    const adA = read("skills/add-domain/SKILL.md");
    check("/add-domain et /add-email de l'administrateur : ni /seo ni /add-cron comme ses gestes, la fiche lue où `requirements` la donne (revue finale 6.47)", /`\/register-cron` does it/.test(adA) && !/`\/add-cron` does it/.test(adA) && /run by the collaborator who holds the project/.test(adA) && /`secrets\[0\]\.procedure`, before its `#`/.test(read("skills/add-email/SKILL.md")) && !/gives the sheet's path in `setup`/.test(read("skills/add-email/SKILL.md")));
  }
  if (HARNESS === "hypervibe-enterprise-collab") check("_setup-auth-users du collaborateur : la connexion Google ou GitHub se demande à l'administrateur, ses skills ne sont pas dans ce harnais (revue finale 6.47)", !/ou lance `\/add-google-auth`|si appliqué via `add-google-auth`|or run `\/add-google-auth`|if applied via `add-google-auth`/.test(read("skills/_setup-auth-users/SKILL.md")) && /Your administrator creates its access/.test(read("skills/_setup-auth-users/SKILL.md")));
}
{
  // Revue finale 6.48 : restes d'étape et code sans appelant.
  const leftovers = [
    has("scripts/registrar/providers/ovh/SETUP.md") && /comes with step 3 of the lot 8/.test(read("scripts/registrar/providers/ovh/SETUP.md")) ? "fiche OVH : « step 3 of the lot 8 »" : null,
    ...["scripts/privacy/services.mjs", "scripts/rgpd-audit.mjs"].filter((f) => has(f) && /In this copy/.test(read(f))).map((f) => `${f} : « In this copy »`),
    has("scripts/dns/providers/cloudflare/index.mjs") && /\(S26, A17\)\. \*\/\n\/\*\* Where the zone's catch-all forwards/.test(read("scripts/dns/providers/cloudflare/index.mjs")) ? "module Cloudflare : un commentaire de documentation orphelin" : null,
    ...["scripts/registrar/credentials.mjs", "scripts/dns/credentials.mjs", "scripts/email/credentials.mjs"].filter((f) => has(f) && /export const FILED_IN|export function handDown/.test(read(f))).map((f) => `${f} : un export sans appelant`),
  ].filter(Boolean);
  check("plus de restes d'étape ni d'export sans appelant dans la zone, l'envoi et le registraire (revue finale 6.48)", leftovers.length === 0);
}
{
  // Revue finale 1.6 : une ancre que les skills citent pour la fiche de toute une capacité (« la section
  // `#plan` de la fiche de l'hébergeur ») existe dans la fiche de chacun de ses modules. La liste vient
  // du relevé des citations des trois harnais (21/10/2026) ; une ancre propre à un module
  // (`#bring-your-own`, le `#move` de l'horloge du dépôt) n'y entre pas.
  const GENERIC = { host: ["sign-in", "organisation-key", "plan", "dashboard", "connect-repository", "logs", "ci-access"], db: ["key", "password"], forge: ["logs", "sign-in", "organisation-key", "transfer"] };
  const missing = [];
  for (const [cap, anchors] of Object.entries(GENERIC)) {
    const dir = `scripts/${cap}/providers`;
    if (!has(dir)) continue;
    for (const provider of readdirSync(join(ROOT, dir))) {
      const sheet = `${dir}/${provider}/SETUP.md`;
      if (!has(sheet)) continue;
      const text = read(sheet);
      for (const a of anchors) if (!text.includes(`{#${a}}`)) missing.push(`${sheet}#${a}`);
    }
  }
  check(`les ancres citées pour toute la fiche d'une capacité existent chez chacun de ses modules (revue finale 1.6)${missing.length ? ` : manquent ${missing.join(", ")}` : ""}`, missing.length === 0);
  if (HARNESS === "hypervibe-enterprise-admin") check("/rotate-tokens, Étape 5 : les clés de site dites par la fiche (`#ci-access`), plus par le préfixe d'un seul hébergeur (revue finale 1.6)", !/hvci-/.test(read("skills/rotate-tokens/SKILL.md")) && /the section `#ci-access` of the sheet says what they are called/.test(read("skills/rotate-tokens/SKILL.md")));
}
{
  // Revue finale 1.15 : restes et propreté du coffre.
  const restes = [
    /folderFailed/.test(read("scripts/vault/i18n.mjs")) ? "i18n.mjs : folderFailed, sans lecteur" : null,
    /\.bashrc\/\.profile|TODO \(Unix port/.test(read("scripts/vault/providers/bitwarden/install.mjs")) ? "install.mjs : .profile annoncé, ou un TODO" : null,
    ...["scripts/vault/launch.mjs", "scripts/vault/interactive.mjs"].filter((f) => !/collect-env[^\n]*\n[^\n]*\[--file \.env\.<name>\]/.test(read(f))).map((f) => `${f} : collect-env sans --file`),
    has("scripts/apply-bienvenue.mjs") && /la\s*\n?\/\/\s*espace|de la espace/.test(read("scripts/apply-bienvenue.mjs")) ? "apply-bienvenue.mjs : « la espace »" : null,
    ...readdirSync(join(ROOT, "skills")).filter((s) => has(`skills/${s}/SKILL.md`) && /export PATH="\$PATH:\$HOME\/\.hypervibe\/bin/.test(read(`skills/${s}/SKILL.md`))).map((s) => `${s} : le dossier d'un seul coffre exporté`),
  ].filter(Boolean);
  check(`plus de restes dans le coffre et ses skills (revue finale 1.15)${restes.length ? ` : ${restes.join(", ")}` : ""}`, restes.length === 0);
  if (HARNESS === "hypervibe") {
    const rotate = read("skills/rotate-secret/SKILL.md");
    const workers = rotate.slice(rotate.indexOf("### Push to Cloudflare Workers"), rotate.indexOf("### Push to the project's clock"));
    check("/rotate-secret : la clé de compte de la zone nommée par account-keys.mjs, et le bloc des Workers lit la clé par wrangler-env-init et son HV_ZONE_KEY, jamais une lecture sans code de sortie (revue finale 1.15)", !/`CLOUDFLARE_API_TOKEN`\/`CF_API_TOKEN`→/.test(rotate) && /wrangler-env-init\.mjs/.test(workers) && /HV_ZONE_KEY/.test(workers) && !/vault\.mjs" get CLOUDFLARE api_token 2>\/dev\/null\)/.test(workers));
  }
}
{
  // Revue finale 1.14 et 1.16 : le même geste fait de la même façon, et les aides internes d'Enterprise en
  // français.
  if (HARNESS === "hypervibe") {
    const rotate = read("skills/rotate-secret/SKILL.md");
    const step7 = rotate.slice(rotate.indexOf("## Step 7 - "), rotate.indexOf("## Step 8 - "));
    check("/rotate-secret, Step 7 : redéployer par la façade de l'hébergeur quand elle le peut, un commit vide seulement pour un site que déploie l'automatisme du dépôt, la clé d'envoi révoquée après (revue finale 1.14)", /host\.mjs" deploy --ref <defaultBranch>/.test(step7) && step7.indexOf('setup-ci.mjs" status') > 0 && step7.indexOf('setup-ci.mjs" status') < step7.indexOf("--allow-empty") && !/it is just a `git commit --allow-empty`/.test(step7) && /Only once the waiter above exits `0`/.test(step7));
    check("_push-env-vars dit quand un commit vide est le seul chemin, au lieu d'interdire tout commit de prétexte (revue finale 1.14)", /Only a site that the repository's automation deploys/.test(read("skills/_push-env-vars/SKILL.md")));
  } else {
    // 1.16 voulait les aides internes d'Enterprise en français, la langue de ses skills d'alors ; depuis la
    // décision 16, elles sont en anglais, comme au solo (`_hash-password` du collaborateur compris,
    // depuis R7b-2 : la vérification le compte, chez lui).
    const helpers = ["_collect-secret", "_push-env-vars", "_generate-secret", "_hash-password"].filter((s) => has(`skills/${s}/SKILL.md`));
    const french = helpers.filter((s) => {
      const t = read(`skills/${s}/SKILL.md`);
      return !/^# .*(Internal helper|Get a value from a provider)/m.test(t) || /^## (Règles|Règles globales|Appel|Usages typiques|Valeurs par défaut)\b/m.test(t);
    });
    check(`les aides internes d'Enterprise sont en anglais, comme au solo (revue finale 1.16, décision 16)${french.length ? ` : encore en français, ${french.join(", ")}` : ""}`, helpers.length >= 3 && french.length === 0 && (HARNESS !== "hypervibe-enterprise-collab" || helpers.includes("_hash-password")));
    check("_push-env-vars : sa description ne promet plus l'environnement de développement pour tout (revue finale 1.14)", !/\(production \+ preview \+ development\)/.test(read("skills/_push-env-vars/SKILL.md")));
  }
  if (HARNESS === "hypervibe-enterprise-admin") check("l'administrateur n'a plus `_hash-password` ni `hash-password.mjs`, sans appelant chez lui, et `_generate-secret` ne l'envoie plus vers eux (revue finale 1.14)", !has("skills/_hash-password/SKILL.md") && !has("scripts/hash-password.mjs") && !/_hash-password/.test(read("skills/_generate-secret/SKILL.md")));
}
{
  // Revue finale 6.49 : chaque skill d'un seul tenant dans sa langue, l'anglais partout depuis la
  // décision 16 (Enterprise était alors en français).
  if (HARNESS === "hypervibe") {
    const audit = read("skills/rgpd-audit/SKILL.md");
    const bis = audit.slice(audit.indexOf("## Step 2 (bis)"), audit.indexOf("## Step 2 (ter)"));
    check("/rgpd-audit du solo : le Step 2 (bis) en anglais, comme le reste de la skill (revue finale 6.49)", /The subprocessors the code cannot reveal/.test(bis) && !/[éèêàùç]|\b(les|une|des|dans|avec|pour)\b/.test(bis));
  } else {
    const upp = read("skills/_update-privacy-policy/SKILL.md");
    check("_update-privacy-policy en anglais chez Enterprise, comme au solo (revue finale 6.49, décision 16)", /^## Rules\r?$/m.test(upp) && !/^## Règles\r?$/m.test(upp) && /^The helper edits/m.test(upp) && !/côté collaborateur|cote collaborateur|Ajouté par la skill elle-même|Ajoute par la skill elle-meme/.test(upp));
  }
  if (HARNESS === "hypervibe-enterprise-admin") {
    const sections = ["add-domain", "new-email-address"].map((s) => read(`skills/${s}/SKILL.md`));
    check("_get-secret, /add-domain et /new-email-address de l'administrateur : en anglais d'un seul tenant, plus de lignes ni de sections en français (revue finale 6.49, décision 16)", /A registrar with an API/.test(read("skills/_get-secret/SKILL.md")) && /The email sender's account/.test(read("skills/_get-secret/SKILL.md")) && sections.every((t) => /^## Resource manifest/m.test(t) && !/^## Manifeste de ressources/m.test(t)));
  }
}
{
  // Décision 16 (R7b) : une skill traduite ne garde plus de prose en français. Lues : chaque ligne de
  // SKILL.md et de ses versions pour d'autres hôtes, hors blocs de code (dont seuls les commentaires
  // sont lus : la ligne entière qui en est un, ou ce qui suit un `#` ou un `//` de fin de ligne, entouré
  // d'espaces). Ce qui reste en français exprès se cite entre « » (une sortie de script
  // que la skill compare, un libellé d'écran tel qu'il s'affiche), en code, ou comme l'identifiant d'un
  // espace du coffre ; deux littéraux de plus : le repère « Étape N » que les messages ne doivent
  // jamais montrer, et la phrase de fin de l'installeur que /start cite entre guillemets droits (la
  // recette des installeurs la lit ainsi). Une ligne compte quand il y reste un accent, une élision
  // (l', d', qu'...) ou deux mots outils français.
  const ACCENT = /[àâäçéèêëîïôöùûüÿœæÀÂÄÇÉÈÊËÎÏÔÖÙÛÜŸŒÆ]/;
  const ELISION = /(?:^|[^\p{L}])(?:[ldjnsc]|qu|jusqu)['’]\p{L}/iu;
  const WORDS = new Set("le la les des du une est sont avec dans qui que quand sans sur pas ne ni au aux ce cette ces il elle ils elles nous vous tu ton ta tes sa ses leur leurs mais donc puis alors jamais toujours chaque rien tout tous toute toutes aussi encore peut doit selon chez entre depuis vers comme seulement ici".split(" "));
  // Un bloc `markdown` (ou `md`) est le gabarit d'un document que la skill fait écrire (le cahier des
  // charges de _spec, le CLAUDE.md minimal de _update-claude-md) : ses lignes `#` sont des titres, dans
  // la langue du document, jamais des commentaires (R7b-2).
  const frenchLines = (text) => {
    const out = [];
    let fence = null;
    let doc = false;
    text.split(/\r?\n/).forEach((raw, i) => {
      const m = /^\s*(```+|~~~+)(.*)$/.exec(raw);
      if (m) {
        if (!fence) {
          fence = m[1][0];
          doc = /^(?:markdown|md)$/i.test(m[2].trim());
        } else if (m[1][0] === fence) fence = null;
        return;
      }
      if (fence && doc) return;
      let src = raw;
      if (fence && !/^\s*(?:#|\/\/)/.test(raw)) {
        const tail = /\s(?:#|\/\/)\s(.*)$/.exec(raw);
        if (!tail) return;
        src = tail[1];
      }
      const line = src
        .replace(/``[^`]*``|`[^`\n]*`/g, " ")
        .replace(/«[^»\n]*»/g, " ")
        .replace(/(?:Projet|Cabinet) - [^"`»\n,;)]*/g, " ")
        .replace(/"Étape N"/g, " ")
        .replace(/"Reviens dans Claude pour continuer\."/g, " ");
      const words = new Set((line.toLowerCase().match(/\p{L}+/gu) ?? []).filter((w) => WORDS.has(w)));
      if (ACCENT.test(line) || ELISION.test(line) || words.size >= 2) out.push(i + 1);
    });
    return out;
  };
  check("... témoin : une ligne de prose française est lue, une chaîne gardée entre « » ou en code ne l'est pas", frenchLines("Tu lis le coffre.").length === 1 && frenchLines("The script says « Item introuvable ».").length === 0 && frenchLines("Run `ls -la` here.\n```bash\necho \"déjà fait\"\n```").length === 0 && frenchLines("```bash\n# relire la clé\n```").length === 1 && frenchLines("```bash\nnode \"$L\" unlock   # bloque jusqu'à la fermeture\n```").length === 1 && frenchLines("```bash\nopen \"https://example.com/page#cle\"   # opens the page\n```").length === 0 && frenchLines("```markdown\n# Cahier des charges\n## Les fonctionnalités\n```").length === 0 && frenchLines("```markdown\n# Cahier des charges\n```\n```bash\n# relire la clé\n```").length === 1);
  if (HARNESS !== "hypervibe") {
    const french = [];
    let read16 = 0;
    for (const s of readdirSync(join(ROOT, "skills")).filter((d) => has(`skills/${d}/SKILL.md`))) {
      for (const f of readdirSync(join(ROOT, "skills", s)).filter((x) => /^SKILL(?:\.[a-z]+)?\.md$/.test(x))) {
        read16 += 1;
        const lines = frenchLines(read(`skills/${s}/${f}`));
        if (lines.length) french.push(`${s}/${f}:${lines.slice(0, 4).join(",")}${lines.length > 4 ? "..." : ""}`);
      }
    }
    check(`les skills traduites d'Enterprise sont en anglais, ce qui reste en français cité entre « », en code ou comme un espace du coffre (décision 16 ; ${read16} fichiers lus)${french.length ? ` : ${french.join(" ; ")}` : ""}`, read16 > 0 && french.length === 0);
  }
  if (HARNESS === "hypervibe") {
    // Au solo, les skills dont le collaborateur a la jumelle et qui gardaient du français (R7b-2, du même
    // geste) : la question et les exemples de `_create-routine` (nommés par la consigne), le titre, le menu
    // et les lignes du CLAUDE.md d'`/add-test`, les commentaires des gabarits d'`/add-pwa`. Les autres skills du solo ne sont pas lues ici : des exemples français y sont voulus
    // (les mots vides d'un slug que /seo cherche...), cités entre guillemets droits.
    const twins = ["_create-routine", "add-test", "add-pwa"];
    const stillFrench = twins.map((s) => [s, frenchLines(read(`skills/${s}/SKILL.md`))]).filter(([, l]) => l.length);
    check(`au solo, _create-routine, /add-test et /add-pwa n'ont plus de prose française, comme leurs jumelles du collaborateur (R7b-2)${stillFrench.length ? ` : ${stillFrench.map(([s, l]) => `${s}:${l.join(",")}`).join(" ; ")}` : ""}`, stillFrench.length === 0);
  }
}
if (HARNESS === "hypervibe") {
  // Revue finale 6.M2 : la façade refuse une seconde clé (5), la skill le lit.
  check("/add-email, Step 3b : le code 5 de `project-key` (le projet a déjà sa clé) lu, rien fait, la rotation en deux gestes (revue finale 6.M2)", /\*\*Exit 5: the project already holds a key\*\*/.test(read("skills/add-email/SKILL.md")) && /never gives a project a second key in silence/.test(read("skills/add-email/SKILL.md")));
}
if (HARNESS === "hypervibe") {
  // R1c solo : fin
}
if (HARNESS === "hypervibe-enterprise-admin") {
  const skillOf = (s) => read(`skills/${s}/SKILL.md`);
  check("les skills d'équipe : un 6 qui porte `vault-without-organisation` n'est pas la clé de gestion absente, et /start dit la note (revue finale 1.5, décision 1)", ["onboard-collab", "share-project", "promote-admin"].every((s) => /6`?\*?\*? with `reason: "vault-without-organisation"`/.test(skillOf(s)) && /6`?\*?\*? without `reason`/.test(skillOf(s))) && /The answer carries a `setAside` field[^\n]*`reason: "vault-without-organisation"`[^\n]*`setAside\.note`/.test(skillOf("start")));
  check("/delete-project et la fiche de l'organisation : les clés de l'espace retirées avant lui, la réponse et le refus lus (revue finale 1.7)", /`keys\.deleted`[^\n]*`keys\.detached`[^\n]*the space is kept/.test(skillOf("delete-project")) && /Les clés partent d'abord, une par une et définitivement/.test(read("scripts/vault/providers/bitwarden/ORG-SETUP.md")));
  const pullAdmin = read("skills/_pull-env-vars/SKILL.md");
  check("_pull-env-vars : le code 2 dit un coffre fermé autant qu'un dépôt à migrer, et la lecture se lance avec la clé de l'organisation, jamais « la forge connectée » (revue finale 1.11)", /\*\*Exit code `2`: nothing is ready for the read, and the message says what\.\*\* A closed vault/.test(pullAdmin) && /migrate-ci <repository>/.test(pullAdmin) && !/the forge's command line, signed in/i.test(pullAdmin));
  const licence = skillOf("start").slice(skillOf("start").indexOf("## Step 11 bis"), skillOf("start").indexOf("**3. Report the result"));
  check("/start 11 bis : la clé rangée dans l'espace partagé est la clé d'organisation, jamais la clé personnelle hvs_, et la fenêtre a sa langue (revue finale 1.13, point 3)", /only if the organisation has an organisation key `HV-ENT-XXXX-XXXX`/.test(licence) && /\*\*Never the admin's personal key `hvs_`\*\*/.test(licence) && /launch\.mjs" add --lang <LANG> --name HYPERVIBE_LICENSE/.test(licence));
  const sk = skillOf("storage-keys");
  const sk2bis = sk.slice(sk.indexOf("## Step 2 bis"), sk.indexOf("## Step 3"));
  check("/storage-keys, code 6 : l'accès de gestion du projet d'abord (la section que nomme `procedure`), puis les clés du site (revue finale 1.M4)", /\*\*The project's management access\*\*/.test(sk2bis) && sk2bis.indexOf("**The project's management access**") < sk2bis.indexOf("**The site's keys**") && /org\.mjs" get-secret "Projet - \$PROJET" <that name> >\/dev\/null/.test(sk2bis));
  check("/delete-project 3.e : l'espace du projet cherché sous son nom complet, une lecture ratée jamais « absent » (B2)", /resolve-space "Projet - <PROJECT>"/.test(skillOf("delete-project")) && !/resolve-space "<PROJECT>"/.test(skillOf("delete-project")) && /mark it `not verified`, never "absent"/.test(skillOf("delete-project")));
  const delA = skillOf("delete-project");
  check("/delete-project : l'avertissement, le rapport et le principe disent les mêmes quatre exceptions, la clé d'envoi comprise (revue finale 6.37)", !/ONLY EXCEPTION|Three exceptions/.test(delA) && /FOUR EXCEPTIONS/.test(delA) && /Four exceptions, all announced from the warning on[^\n]*\*\*sending key\*\*/.test(delA) && /with FOUR exceptions/.test(delA));
  // R1c administrateur : fin
}
if (HARNESS === "hypervibe-enterprise-collab") {
  const pps = read("skills/pull-project-secrets/SKILL.md");
  check("/pull-project-secrets : une clé lue remplace la valeur locale, jamais « sans écraser » ni « n'ajoute que ce qui manque » (revue finale 1.10)", !/sans écraser|n'ajoute que ce qui manque|without overwriting|only adds what is missing/i.test(pps) && /a key read online replaces the local value of the same name/.test(pps));
  check("/pull-project-secrets, Étape 2 : `account` lu avant la fenêtre (revue finale 1.8)", pps.indexOf("vault.mjs\" account") > 0 && pps.indexOf("vault.mjs\" account") < pps.indexOf("launch.mjs\" unlock"));
  const pullCollab = read("skills/_pull-env-vars/SKILL.md");
  check("_pull-env-vars : le dépôt d'un projet nommé tel que la forge le donne, jamais composé `<org>/<project>` (revue finale 1.M6)", !/<org>\/<project>/.test(pullCollab) && /forge\.mjs" repository --project-dir/.test(pullCollab) && /never composed/.test(pullCollab));
  const authCollab = read("skills/add-auth/SKILL.md");
  const casA = authCollab.slice(authCollab.indexOf("### Case A"), authCollab.indexOf("### Case B"));
  const casC = authCollab.slice(authCollab.indexOf("### Case C"));
  check("/add-auth, cas A et C : la base de ce poste lue avant d'écrire (sa base d'essai seulement), la vérification d'avant --force avant toute poussée (C1)", casA.indexOf("HYPERVIBE_DB_TARGET") > 0 && casA.indexOf("HYPERVIBE_DB_TARGET") < casA.indexOf("**Build the hybrid `auth.ts`**") && /schema-drift\.mjs"` from `<WEB_DIR>`\. Exit 0/.test(casA) && !/\*\*`pnpm db:push`\*\*/.test(casA + casC) && /as in point 1 of Case A/.test(casC) && /as in point 5 of Case A/.test(casC));
  // R1c collaborateur : fin
}

// ── R2 (passe avant le lot 9, 22/10/2026) : la base, le stockage et les sauvegardes (zone 2) ──────
{
  // The sheets of the database modules, the same in every harness.
  const sb = read("scripts/db/providers/supabase/SETUP.md");
  const pg = read("scripts/db/providers/postgres/SETUP.md");
  const sbOrg = sb.slice(sb.indexOf("{#organisation}"), sb.indexOf("{#transfer}"));
  const pgOrg = pg.slice(pg.indexOf("{#organisation}"), pg.indexOf("{#transfer}"));
  check("fiches Supabase et PostgreSQL : un renouvellement, ou une livraison sur une base en service, se suit d'un redéploiement (revue finale 2.1, 2.M1)", /redeploy: "now"/.test(sb) && /production is redeployed right after/.test(sbOrg) && /redeploy: "now"/.test(pg) && /redeploys production so that the site takes the new one; and only once that deployment is ready/.test(pg));
  check("fiches Supabase et PostgreSQL, en organisation : l'état d'aujourd'hui (intégration continue, ni base d'essai ni clé limitée au projet, leurs codes), plus de « lot 7 ... until then » (revue finale 2.15)", ![sb, pg].some((t) => /lot 7 of the plan|[Uu]ntil then/.test(t)) && [sbOrg, pgOrg].every((t) => /Continuous integration works without copies/.test(t) && /ensure-db-copy` answers code 4/.test(t) && /mint-db-project-key` code 4/.test(t)));
}
if (HARNESS === "hypervibe") {
  const addDb = read("skills/add-db/SKILL.md");
  const sd = read("scripts/setup-db.mjs");
  check("/add-db : `deliver` n'est plus dit « relu chez le fournisseur », sa réponse `redeploy` est lue, et DB_CONNECTION_IN_SERVICE se traite sans rien émettre (revue finale 2.1)", !/reads it again at the provider/.test(addDb) && /\(`redeploy`\)/.test(addDb) && /DB_CONNECTION_IN_SERVICE/.test(addDb) && /Never run `db\.mjs deliver` just to get past this message/.test(addDb));
  check("setup-db : la connexion d'après création par la façade (jamais émise sur une base en service), et tout arrêt livre d'abord celle qu'il a émise (revue finale 2.1)", /connectionsAfterCreate\(opened, made\)/.test(sd) && /function fail\(msg\) \{\n\s*console\.error\([^\n]*\);\n\s*sayKept\(keepIssued\(\)\);/.test(sd.replace(/\r\n/g, "\n")) && !/reads it (?:again )?at the provider/.test(sd));
  const menu4 = addDb.slice(addDb.indexOf("| 4 (re-wire the code)"), addDb.indexOf("| 5 (something else)"));
  const mono = addDb.slice(addDb.indexOf("## Step 2 - Monorepo"), addDb.indexOf("## Step 3"));
  const menu2 = addDb.slice(addDb.indexOf("| 2 (migrate to a new DB)"), addDb.indexOf("| 3 (reset schema)"));
  const sdn = sd.replace(/\r\n/g, "\n");
  check("/add-db, choix 2 : l'archive ne libère le nom que là où elle répond un `renamedTo` ; `setup-db --new` seulement alors, jamais sur un `null` ; et `--new` refuse avant de rien créer ni émettre (revue finale 2.3)", /read `renamedTo` in its answer/.test(menu2) && /setup-db\.mjs --name <project-name> --new/.test(menu2) && /\*\*`null`\*\* \(this provider keeps the name\): never run `setup-db\.mjs`/.test(menu2) && !/which frees its name/.test(addDb) && /if \(newOnly\) fail\(takenMessage\(displayName\)\);/.test(sdn) && /if \(newOnly && !made\.created\) fail\(takenMessage\(opened\.displayName\)\);\n\s*state\.projectId = made\.database\.id;/.test(sdn) && !/which frees its name/.test(sdn));
  const delS = read("skills/delete-project/SKILL.md");
  // Décision 19 : le bucket des exports part avec la base, sous sa réponse de sauvegarde ; fini le « gardé » de 2.4.
  check("/delete-project : le bucket des copies de la semaine de la base part avec la base, sous sa réponse de sauvegarde, sa clé à retirer à sa page et au coffre, son automatisme mis en pause (décision 19, après la revue finale 2.4)", /`storage\.exports`: the bucket of the database's \*\*weekly exports\*\*/.test(delS) && /The weekly copies of the database, when it has an export/.test(delS) && /It \*\*goes with the database\*\*: destroyed once the database is, under the same backup answer \(`<DB_BACKUP>`/.test(delS) && /`exports`: an entry of the report too/.test(delS) && /destroyed with the database \(`status: "deleted"`/.test(delS) && /\*\*The weekly exports\.\*\*/.test(delS) && !/The weekly exports that stay|never offer to delete it/.test(delS) && /`key\.byHand`/.test(delS) && /vault\.mjs" delete <key\.vaultItem>/.test(delS) && /EXPORT\.md#stop/.test(delS));
  check("/add-db, choix 4 et monorepo : le code re-câblé par `db.mjs wire-client` (le client, ce qu'il importe, la config), jamais par setup-db ni en retirant DATABASE_URL (revue finale 2.1, 2.2)", /db\.mjs" wire-client --project-dir "<WEB_DIR>"/.test(menu4) && /Never `setup-db\.mjs` here/.test(menu4) && !/remove `DATABASE_URL`/.test(addDb) && /db\.mjs" wire-client --client-dir packages\/db\/src --config packages\/db\/drizzle\.config\.ts/.test(mono) && /wireClient\(opened\)/.test(sd));
}
if (HARNESS === "hypervibe-enterprise-collab") {
  const addDbC = read("skills/add-db/SKILL.md");
  const step2c = addDbC.slice(addDbC.indexOf("## Step 2"), addDbC.indexOf("## Step 3"));
  const step3c = addDbC.slice(addDbC.indexOf("## Step 3"), addDbC.indexOf("## Step 5"));
  const t3At = step3c.indexOf("dbCredentials: { url: env.DATABASE_URL }");
  check("/add-db (collaborateur) : le client, ce qu'il importe et la config posés par `db.mjs wire-client`, les paquets de développement installés, la config de T3 écrite seulement si elle manque et avant le câblage (revue finale 2.2)", t3At > 0 && step3c.indexOf('db.mjs" wire-client --project-dir "<WEB_DIR>"') > t3At && /If it is missing, write it first/.test(step3c) && /pnpm add -D drizzle-kit <driver\.devPackages>/.test(step3c) && /db\.mjs" wire-client --client-dir packages\/db\/src/.test(step2c) && /pnpm add -D drizzle-kit <driver\.devPackages>/.test(step2c));
  check("/add-db (collaborateur) : hors de sa base d'essai, le choix 3 re-câble sans pousser ; DATABASE_URL dans `.env`, jamais `.env.local` ; la doctrine de lecture laissée au bloc géré (revue finale 2.13)", /without the schema push that ends it/.test(addDbC) && /\*\*only if it is your sandbox database\*\*/.test(step3c) && /\*\*only if it is your sandbox database\*\*/.test(step2c) && !/\.env\.local/.test(addDbC) && !/Queries: only read/.test(addDbC));
}
if (HARNESS === "hypervibe-enterprise-admin") {
  const addDbA = read("skills/add-db/SKILL.md");
  const existing = addDbA.slice(addDbA.indexOf("- **`existing`**"), addDbA.indexOf("- **`created`**"));
  const bis = addDbA.slice(addDbA.indexOf("## Step 2 bis"), addDbA.indexOf("## Step 3"));
  const step3 = addDbA.slice(addDbA.indexOf("## Step 3"), addDbA.indexOf("## Step 4"));
  check("/add-db (admin), base existante : vérifier, c'est lire (coffre, dépôt, hébergement), jamais relivrer (revue finale 2.1)", /Checking means reading, never delivering again/.test(existing) && /org\.mjs" get-secret "Projet - \$PROJET" DATABASE_URL/.test(existing) && /forge\.mjs" secrets --repo/.test(existing) && /host\.mjs" vars list/.test(existing) && !/deliver-database-url/.test(existing) && !/all idempotent/.test(addDbA));
  check("/add-db (admin) : après une livraison sur une base en service, la production redéployée depuis sa branche et CE déploiement suivi, puis seulement le rappel déplacé (revue finale 2.1, 2.M1)", /BRANCHE="<defaultBranch>"/.test(addDbA) && /host\.mjs" deploy --ref "\$BRANCHE" --environment production/.test(bis) && /host\.mjs" wait --id/.test(bis) && /do not move the reminder/.test(bis) && /register it only once production is redeployed/.test(step3));
  const delA2 = read("skills/delete-project/SKILL.md");
  // Décision 19 : chez l'administrateur aussi, les copies partent avec la base retirée (archivée).
  check("/delete-project (admin) : le bucket des copies de la semaine de la base part avec la base retirée, sous la réponse de la sauvegarde de 1.c, sa clé à retirer à sa page (décision 19, après la revue finale 2.4)", /`exports` not empty → the bucket of the database's \*\*weekly copies\*\*/.test(delA2) && /It \*\*goes with the database\*\*/.test(delA2) && /Remember `<BASE_SAUVEGARDEE>` for Step 5\.g/.test(delA2) && /destroy "<BUCKET>" --residency <RESIDENCY> --confirm "<BUCKET>" --backed-up <BASE_SAUVEGARDEE>/.test(delA2) && /each database of 3\.b was archived in 5\.f/.test(delA2) && /`key\.byHand`/.test(delA2) && !/it \*\*stays\*\*, whatever happens to the database|\(`exports` of 3\.g\): kept/.test(delA2));
  check("/add-db (admin) : chez un fournisseur sans copies, ce que le harnais fait et ne fait pas, plus « pas encore faite ... en attendant » (revue finale 2.15)", !/not done by the harness yet/.test(addDbA) && /continuous integration works, but the harness makes neither a collaborator's sandbox database/.test(addDbA));
  const np = read("skills/new-project/SKILL.md");
  const np9b = np.slice(np.indexOf("### 9.b"), np.indexOf("## Step 9 bis"));
  check("/new-project (admin) : chez un fournisseur où chaque livraison émet une connexion, livrée une seule fois, partout, la clé de la création retirée ; plus de chaîne « relue chez le fournisseur » (revue finale 2.18)", /`LIVRAISON_UNIQUE` \(`deliverOnce`\)/.test(np) && /LIVRAISON_UNIQUE true: skip this command/.test(np) && /LIVRAISON_UNIQUE true, or exit 4 that names #organisation: skip it/.test(np) && /--space "\$COLL_ID" --retire-others/.test(np9b) && !/read back at the (?:database )?provider|reads it back at the provider|reads the string back/.test(np));
}
{
  // Revue finale 2.19 : la propreté de la zone, là où chaque fichier existe.
  const at19 = (rel) => (has(rel) ? read(rel) : null);
  const neon = at19("scripts/db/providers/neon/index.mjs");
  if (neon !== null) {
    const job = neon.slice(neon.indexOf("export function backupJob()"), neon.indexOf("export function backupJob()") + 1600);
    check("Neon : le travail de sauvegarde ne porte plus de champ que rien ne lit (secretNames), et un seul commentaire le coiffe (revue finale 2.19)", !/secretNames:/.test(job) && !/\*\/\n\/\*\* What this module brings to the clock/.test(neon));
  }
  const exp = at19("scripts/db/export.mjs");
  if (exp !== null) check("export.mjs : les cinq noms du stockage dits cinq (revue finale 2.19)", /The five of them that are the storage's/.test(exp));
  const save = at19("skills/save-project/SKILL.md");
  if (save !== null) check("/save-project : le zip fait par le script, plus aucun Python à installer (revue finale 2.19)", !/Python/.test(save));
  const guard = at19("hooks/rules.mjs");
  if (guard !== null) check("le garde-fou renvoie au contrôle du schéma par son nom de la façade, plus par l'alias (revue finale 2.19)", !/scripts\/neon\/schema-drift\.mjs/.test(guard));
  const target = at19("scripts/db-target.mjs");
  if (target !== null) check("db-target.mjs : le préfixe des bases d'essai pris au contrat, jamais recopié (revue finale 2.19)", /import \{ PREVIEW_PREFIX \} from "\.\/db\/contract\.mjs";/.test(target) && !/const PREVIEW_PREFIX =/.test(target));
  const prov = at19("scripts/provision-project.mjs");
  if (prov !== null) check("provision-project.mjs : le commentaire de mintDbProjectKey coiffe sa fonction (revue finale 2.19)", /removedOldKeys:string\[\]\}>\}\n \*\/\nexport async function mintDbProjectKey/.test(prov.replace(/\r\n/g, "\n")));
}
if (existsSync(join(ROOT, "skills", "quotas", "SKILL.md"))) {
  const quotas = read("skills/quotas/SKILL.md");
  check("/quotas : la borne de chaque service et le temps à laisser à la commande, plus le délai de 10 s par service ni « 2-5 secondes » (revue finale 2.17)", !/10s timeout|timeout 10s|2-5 sec/.test(quotas) && /`timeout: 180000`/.test(quotas) && /« Délai dépassé »/.test(quotas));
}

// ── La forge et l'équipe (revue finale, zone 5, étape R3) ───────────────────────────────────────
{
  // 5.1 : `_ensure-tools-path` ne nomme plus l'outil de la forge, que son module trouve là où il dit
  // qu'il se pose ; les deux /bootstrap ne le lui prêtent plus.
  const boot = has("skills/bootstrap/SKILL.md") ? read("skills/bootstrap/SKILL.md") : null;
  if (boot !== null) check("/bootstrap : `_ensure-tools-path.sh` n'est plus dit ajouter l'outil de la forge au PATH, que son module trouve lui-même (revue finale 5.1)", !/command lines of the forge and the host to the PATH|pnpm and the forge's tool|pnpm et l'outil de la forge/.test(boot) && /where its module says it lands|through its module, which knows where it lands/.test(boot));
}

{
  // 5.2 : le manifeste d'un projet adopté nomme le dépôt de l'organisation ; la fiche ne promet plus
  // une mise à jour qu'aucun code ne faisait.
  const ghSheet = has("scripts/forge/providers/github/SETUP.md") ? read("scripts/forge/providers/github/SETUP.md") : null;
  if (ghSheet !== null) check("fiche GitHub : le manifeste nomme l'ancienne adresse jusqu'à ce que le harnais y écrive la nouvelle, plus de mise à jour promise sans code (revue finale 5.2)", !/the harness still updates the project's manifest to the new address/.test(ghSheet) && /until the harness writes the new one there \(`\/adopt-project`/.test(ghSheet));
  if (has("skills/adopt-project/SKILL.md")) {
    const adopt = read("skills/adopt-project/SKILL.md");
    check("/adopt-project : adopt-manifest met le dépôt de l'organisation dans le manifeste des ressources, et la skill le lit (revue finale 5.2)", /`repository\.status: "updated"`/.test(adopt) && /`repository\.former`/.test(adopt) && /`repository\.name`/.test(adopt) && !/`status: "unchanged"` without (?:a )?clock/.test(adopt));
  }
  if (has("skills/transfer-project/SKILL.md")) {
    const transfer = read("skills/transfer-project/SKILL.md");
    check("/transfer-project : le manifeste qui nomme encore l'ancien dépôt n'est pas changé à la main, l'administrateur l'écrit en adoptant (revue finale 5.2)", /The project's manifest still names the old repository: do not change it by hand/.test(transfer) && /\/adopt-project/.test(transfer));
  }
}

if (has("skills/onboard-collab/SKILL.md")) {
  // 5.7 : une adresse déjà membre, ou celle d'un compte que la forge fait entrer aussitôt.
  const onboard = read("skills/onboard-collab/SKILL.md");
  const promote = read("skills/promote-admin/SKILL.md");
  check("/onboard-collab et /promote-admin lisent « added » (un compte entré aussitôt par son adresse) et « member » (une adresse déjà membre) (revue finale 5.7)", /`"state": "added"`/.test(onboard) && /link-identity "<email>" "<login>"/.test(onboard) && /`"state": "added"`/.test(promote) && /`"state": "member"` → their address is that of a member/.test(promote));
}

{
  // 5.5 (décision 6) : le droit de publier reste la liste ; chez GitLab, publier passe par un Maintainer.
  if (has("skills/manage-collabs/SKILL.md")) {
    const mc = read("skills/manage-collabs/SKILL.md");
    const docFr = read("skills/manage-collabs/DOC.fr.md");
    const docEn = read("skills/manage-collabs/DOC.md");
    check("/manage-collabs lit `publishes` (jamais « peut publier » pour un Developer chez GitLab), et ses pages ne disent plus le verrou strict payant partout (décision 6, revue finale 5.5)", /`publishes: false`/.test(mc) && /publishing going through a Maintainer of the project/.test(mc) && /already there and free at others, where publishing then goes through a Maintainer of the project/.test(mc) && !/GitLab/.test(mc) && !/protections payantes de l’espace de code/.test(docFr) && !/paid protections of the code space/.test(docEn) && /un Maintainer du projet/.test(docFr) && /a Maintainer of the project/.test(docEn));
    const panel = has("scripts/dashboard/ui/panels/prod.mjs") ? read("scripts/dashboard/ui/panels/prod.mjs") : "";
    const app = has("scripts/dashboard/ui/app.mjs") ? read("scripts/dashboard/ui/app.mjs") : "";
    check("... le tableau de bord le dit aussi : le panneau et la confirmation lisent la barrière de la forge, l'annonce prend les mots du geste", /projects\.barrier === "protected-branch"/.test(panel) && /data-barrier=/.test(panel) && /barrier === "protected-branch"/.test(app) && /reponse\.message \|\| succes/.test(app));
  }
  if (HARNESS === "hypervibe") {
    const addCollab = read("skills/add-collab/SKILL.md");
    check("/add-collab (solo) : publier, c'est pousser ou fusionner dans la branche principale, qu'une forge qui la protège réserve à ses mainteneurs (revue finale 5.5)", /Whoever may push or merge into the main branch publishes/.test(addCollab) && /only a maintainer/.test(addCollab));
  }
}

if (has("scripts/forge/providers/gitlab/SETUP.md")) {
  // 5.M1 (décision 8) : chez GitLab, un membre entre dans le groupe en lecture, Developer projet par projet.
  const glSheet = read("scripts/forge/providers/gitlab/SETUP.md");
  check("fiche GitLab : un membre entre dans le groupe comme Reporter et devient Developer de chaque projet qui lui est ouvert, plus « a Developer otherwise » (décision 8, revue finale 5.M1)", /a Reporter otherwise/.test(glSheet) && /join its group as \*\*Reporters\*\*/.test(glSheet) && !/a Developer otherwise/.test(glSheet) && !/collaborators join its projects as \*\*Developers\*\*/.test(glSheet));
}

if (HARNESS === "hypervibe") {
  // Décision 18 : une base qu'on remplace chez un fournisseur dont l'archivage garde le nom est
  // détruite après la sauvegarde, jamais archivée en laissant le site sans base.
  const addDb18 = read("skills/add-db/SKILL.md");
  const choice2 = addDb18.slice(addDb18.indexOf("| 2 (migrate to a new DB) |"), addDb18.indexOf("\n", addDb18.indexOf("| 2 (migrate to a new DB) |")));
  check("/add-db, choix 2 : lit d'avance `archiveFreesName` (db.mjs requirements) ; s'il est faux, propose de detruire apres la sauvegarde (`--backed-up yes`), jamais d'archiver en laissant le site sans base (decision 18)", /read `archiveFreesName` in `node "\$\{CLAUDE_SKILL_DIR\}\/\.\.\/\.\.\/scripts\/db\/db\.mjs" requirements`/.test(choice2) && /\*\*`false`\*\*[^|]*do not archive/.test(choice2) && /destroy <project-name> --confirm <project-name> --backed-up yes/.test(choice2) && choice2.indexOf("**`false`**") < choice2.indexOf("archive <project-name> --confirm"));
}

{
  // 5.9 : là où une skill suit une relance par `wait-run ... --attempt`, elle dit de laisser l'option
  // de côté quand la réponse ne rend pas d'`attempt` (une forge n'en rend pas, et la façade refuse
  // une valeur qui n'est pas un nombre).
  const sansClause = [];
  for (const name of readdirSync(join(ROOT, "skills"))) {
    if (!has(`skills/${name}/SKILL.md`)) continue;
    const text = read(`skills/${name}/SKILL.md`).replace(/\r\n/g, "\n");
    const clause = /without an `attempt`/;
    for (const m of text.matchAll(/wait-run[^\n]*--attempt/g)) {
      if (!clause.test(text.slice(Math.max(0, m.index - 700), m.index + 300))) sansClause.push(name);
    }
  }
  check("chaque `wait-run --attempt` d'une skill dit de laisser l'option de côté quand la réponse n'a pas d'`attempt` (revue finale 5.9)", sansClause.length === 0);
}

if (has("skills/share-project/SKILL.md") && has("skills/adopt-project/SKILL.md")) {
  // 5.14 : /share-project cherche le nom tel quel, comme /adopt-project le garde.
  const share = read("skills/share-project/SKILL.md");
  check("/share-project cherche un nom donné tel quel, ne le normalise que dicté en langage courant, jamais pour un projet adopté (revue finale 5.14)", !/Normali[sz]e the project's name (?:in|to|into) a slug if needed/.test(share) && /a name given is looked up \*\*as is\*\*/.test(share) && /never for an adopted project/.test(share));
}

if (HARNESS === "hypervibe-enterprise-admin") {
  // C3 (décision 14) : ce que la fenêtre écrit dans le coffre de ce poste passe dans celui de
  // l'organisation par le tube, avec tous les champs de l'élément. `move-secret` y cherchait
  // l'élément personnel dans le coffre de l'organisation, qui peut être un autre.
  const gestes = ["skills/start/SKILL.md", "skills/_setup-gsc/SKILL.md", "skills/add-domain/SKILL.md", "skills/add-backup-db/SKILL.md", "skills/storage-keys/SKILL.md", "skills/add-email/SKILL.md", "scripts/storage/providers/r2/SETUP.md", "scripts/storage/providers/s3/SETUP.md", "scripts/vault/providers/bitwarden/ORG-SETUP.md"];
  const textes = [...gestes, "skills/offboard-collab/SKILL.md"];
  const deplace = textes.filter((f) => has(f) && /(?:org\.mjs"|"\$ORG"|`org\.mjs) move-secret/.test(read(f)));
  const sansTube = gestes.filter((f) => !has(f) || !/secret-pipe\.mjs"? --json --vault (?:[^\n]|\\\n)*?--fields (?:[^\n]|\\\n)*?put-secret/.test(read(f)));
  check("plus aucune skill ni fiche de l'administrateur ne range une clé par `move-secret` après une fenêtre : le tube, avec tous les champs de l'élément (décision 14, C3)", deplace.length === 0 && sansTube.length === 0, `move-secret : ${deplace.join(", ")} | sans tube : ${sansTube.join(", ")}`);
  const gsc = read("skills/_setup-gsc/SKILL.md");
  const domaine14 = read("skills/add-domain/SKILL.md");
  check("... la copie personnelle d'une clé que les scripts de l'administrateur lisent dans le coffre de ce poste n'est retirée que si l'organisation s'y lit aussi (pas de `setAside`)", [gsc, domaine14].every((t) => /\*\*only if the organisation is read in this machine's vault\*\* \(no `setAside`/.test(t)));
}

// ── R4, l'horloge, les processus et les automatismes (revue finale, zone 4) ─────────────────────
if (has("skills/_ensure-ai/SKILL.md") && has("skills/_create-agent/SKILL.md")) {
  // 4.8 : une clé de gestion illisible n'est jamais prise pour absente, et la mise en place, qui en
  // rangerait une seconde par-dessus la première, n'est menée que sur une absence dite par le coffre.
  const ensure = read("skills/_ensure-ai/SKILL.md");
  const agent = read("skills/_create-agent/SKILL.md");
  // Depuis la capacité `ai` (22/11/2026), dans les mots de sa façade : `unreachable` au statut,
  // `vault-unreadable` à la création de la clé.
  check("_ensure-ai et _create-agent : un coffre illisible se dit et arrête tout, jamais la mise en place de la clé (revue finale 4.8)", /`reason: "unreachable"` with a vault that answered neither the\s+key nor its\s+absence/.test(ensure) && /never the one-time\s+setup of the provider's sheet/.test(ensure) && /`reason: "vault-unreadable"` -> the vault could not be read, which is\s+not an absent key: say its `error` and stop\. Never the one-time setup\./.test(ensure) && /`reason: "unreachable"` -> the vault or the provider answered with neither the\s+key nor its absence/.test(agent) && /Never the one-time setup,/.test(agent));
}
if (has("skills/add-ai-to-project/SKILL.md")) {
  const ai = read("skills/add-ai-to-project/SKILL.md");
  check("/add-ai-to-project : `coffre-illisible` se dit et s'arrête, jamais 3.b (revue finale 4.8)", /\*\*`raison: "coffre-illisible"`\*\* → the vault answered, but neither with the key nor with its absence: say its `message` and stop\. Never Step 3\.b/.test(ai));
  check("/add-ai-to-project : « le coffre de l'organisation », jamais « du cabinet » en prose (revue finale 4.15 a)", !/cabinet's (?:vault|collection)|(?:vault|collection) of the cabinet/i.test(ai) && /in the organisation's vault \(item `OPENROUTER`/.test(ai));
}
if (HARNESS === "hypervibe-enterprise-collab") {
  // Ajout B1 : la clé d'IA du projet se lit là où l'installation l'écrit, le .env du dossier du
  // site (puis son .env.local), jamais dans le seul .env.local, que /install-project ne crée pas.
  const ensure = read("skills/_ensure-ai/SKILL.md");
  check("_ensure-ai (collaborateur) lit la clé d'IA du projet par env-value.mjs dans le dossier du site, jamais dans le seul .env.local (ajout B1)", (ensure.match(/env-value\.mjs" --project-dir "<WEB_DIR>" OPENROUTER_API_KEY/g) ?? []).length === 2 && !/\.env\.local"/.test(ensure));
  const pull = read("skills/pull-project-secrets/SKILL.md");
  const install = read("skills/install-project/SKILL.md");
  check("/pull-project-secrets et /install-project disent que les clés du coffre vont dans le .env du dossier du site (ajout B1)", /writing them into the site folder's `\.env`, and into its `\.env\.local` if it has one/.test(pull) && !/refreshes the local configuration file\*\* \(`\.env\.local`\)/.test(pull) && !/(?:will )?write the `\.env\.local`/.test(install) && /lands directly in the site folder's `\.env` \(and in its `\.env\.local`, if it has one\)/.test(install));
}
if (has("skills/manage-infra/SKILL.md")) {
  // 4.5 : la console de l'infrastructure liste les projets de l'organisation chez la forge (jamais
  // les dossiers d'un poste), ne promet aucune validation de personne, et ne compare les processus
  // qu'à cette liste.
  const infra = read("skills/manage-infra/SKILL.md");
  check("/manage-infra : les projets de l'organisation lus chez la forge, jamais un chemin de poste ; la synthèse compare les processus à cette liste (revue finale 4.5)", /node "\$\{CLAUDE_SKILL_DIR\}\/\.\.\/\.\.\/scripts\/forge\/forge\.mjs" repositories/.test(infra) && !/C:\\DEV|(?:projects|they) live in/.test(infra) && /among the organisation's repositories \(the list of step 2, read at the forge; without this list, compare nothing\)/.test(infra));
  check("/manage-infra : aucune validation de personne promise, un résumé qui renvoie à /manage-collabs (revue finale 4.5)", !/offers? to confirm them|checks? the pending members|I confirm this collaborator|↳ Collaborators awaiting validation/.test(infra) && /are not managed here: one line summarizes them, and points to `\/manage-collabs`/.test(infra));
}
if (has("scripts/clock/providers/scaleway-jobs/SETUP.md")) {
  // 4.6 : un coffre fermé n'est pas « pas de clé ».
  const sheet = read("scripts/clock/providers/scaleway-jobs/SETUP.md");
  check("fiche de l'horloge Scaleway : `no-key` quand le coffre ne tient pas la clé, jamais quand il est fermé (revue finale 4.6)", /`reason: "no-key"`: the vault does not hold it;/.test(sheet) && !/does not hold it, or is closed/.test(sheet) && /A closed vault is not that: the facade then ends in 2 or 3/.test(sheet));
}
if (has("scripts/process/providers/render/SETUP.md")) {
  // 4.11 : l'espace de l'organisation, rangé par /add-process à côté de sa clé.
  const sheet = read("scripts/process/providers/render/SETUP.md");
  check("fiche Render : la clé de l'organisation et son espace rangés par /add-process, l'espace à côté de la clé, lu pour chaque projet (revue finale 4.11)", /stores it at the first step of `\/add-process`/.test(sheet) && !/stores it with `\/start`/.test(sheet) && /in an organisation's harness, next to the organisation's key in the vault, for every project/.test(sheet));
}
if (has("skills/add-process/SKILL.md")) {
  const add = read("skills/add-process/SKILL.md");
  check("/add-process : l'espace choisi est rangé au coffre et relu, et une création qui répond `#space` renvoie à l'étape 1 (revue finale 4.11)", /The choice is stored in the vault, next to the organisation's key \(`keptIn: "vault"`\)/.test(add) && /A `procedure` that ends in `#space`: no space of the organisation is chosen/.test(add));
}
if (has("skills/add-automation/SKILL.md") && has("skills/_create-process/SKILL.md") && HARNESS === "hypervibe") {
  // 4.14 f : ce qu'un envoi déploie dépend du service (un dépôt construit, une image se déploie).
  const auto = read("skills/add-automation/SKILL.md");
  const create = read("skills/_create-process/SKILL.md");
  const dash = read("skills/add-agent-dashboard/SKILL.md");
  check("/add-automation et _create-process : un envoi redéploie chez un service qui construit depuis le dépôt, une image se déploie par la façade, jamais d'attente par commit pour elle ; plus de « monorepo » (revue finale 4.14 f)", /A service that runs an image \(`build: "image"`\) deploys nothing on a push/.test(auto) && !/each push that changes its folder deploys it again\. Follow/.test(auto) && !/monorepo created, worker deployed/.test(auto) && !/Each push that changes this folder deploys the process again\./.test(auto) && /at a service that builds from the repository \(`build: "repository"`, Step 1\)/.test(create) && !/each push that changes this folder deploys it again\.$/m.test(create));
  check("/add-agent-dashboard : le dossier du site est `<WEB_DIR>`, jamais `apps/web` écrit en dur (revue finale 4.14 f)", !/apps\/web\/src/.test(dash) && /`<WEB_DIR>\/src\/app\/admin\/agents\/\[name\]\/page\.tsx`/.test(dash));
}
if (HARNESS === "hypervibe-enterprise-collab") {
  // 4.M2 : la demande nomme le dépôt tel que la forge le donne ; 4.14 f : ce qu'une publication redéploie.
  const create = read("skills/_create-process/SKILL.md");
  check("_create-process (collaborateur) : le dépôt de la demande lu chez la forge (`repo`), jamais découpé dans l'adresse d'origin (revue finale 4.M2)", /forge\.mjs" repository --project-dir "<project-root>"/.test(create) && /the repository's full name, read at the forge \(its `repo`\)/.test(create) && !/(?:cut|reduced) to its last two segments/.test(create));
  check("... et ce qu'une publication redéploie dépend du service (revue finale 4.14 f)", /At a service that builds from the repository, each publication that changes `apps\/<NAME>\/` deploys it again; at a service that runs it from an image, the administrator is the one who deploys it again/.test(create) && !/; each publication that changes this folder deploys it again\./.test(create));
}
if (has("skills/register-cron/SKILL.md")) {
  // 4.12 : l'administrateur passe le fuseau du collaborateur à une horloge qui en garde un.
  const cron = read("skills/register-cron/SKILL.md");
  check("/register-cron : l'horaire dans le fuseau du collaborateur passe par --timezone, l'UTC sinon (revue finale 4.12)", /--schedule "<CRON_LOCAL>" --timezone "<TASK_TZ>"/.test(cron) && /run the dry run again with the UTC expression \(Step 0\), without `--timezone`/.test(cron) && /`CRON_LOCAL` and `TASK_TZ`/.test(cron));
}
if (HARNESS === "hypervibe-enterprise-collab") {
  const cron = read("skills/add-cron/SKILL.md");
  check("/add-cron (collaborateur) : l'horloge de l'organisation « peut ne connaître que l'UTC », et la demande porte le fuseau (revue finale 4.12)", /which may only know UTC/.test(cron) && !/which (?:only knows|knows only) UTC/.test(cron) && /in my timezone `<TASK_TZ>`: `<CRON_LOCAL>`/.test(cron));
}
{
  // 4.13 : le planificateur du dépôt d'un projet porte UN nom au manifeste, dans les trois harnais
  // (un projet passe du harnais d'une personne à celui d'une organisation avec son manifeste).
  const track = read("skills/_track-resource/SKILL.md");
  const cron = has("skills/add-cron/SKILL.md") ? read("skills/add-cron/SKILL.md") : "";
  check("le planificateur du dépôt s'écrit `clock=repository` au manifeste, documenté dans _track-resource, écrit ainsi par /add-cron (revue finale 4.13)", /`clock=repository`/.test(track) && /`clock=shared`/.test(track) && !/clock=project/.test(track) && !/clock=project/.test(cron) && (!cron || /clock=<shared\|repository>|`repository` for the project's clock/.test(cron)));
}
{
  // Banc européen du 08/11/2026 (U-8) : sur l'horloge partagée, /add-cron écrivait l'horaire en UTC et
  // la tâche glissait d'une heure en été ; elle écrit l'heure locale et passe le fuseau.
  const cron = has("skills/add-cron/SKILL.md") ? read("skills/add-cron/SKILL.md") : "";
  const partagee = cron.split("### If `CHOICE=shared`")[1]?.split("```")[1] ?? "";
  check("/add-cron, horloge partagée : l'horaire est écrit en heure locale, et la commande passe le fuseau (banc du 08/11/2026)", !cron || !/schedule-route\.mjs/.test(partagee) || (/--timezone "<TASK_TZ>"/.test(partagee) && !/5-field \*\*UTC\*\* cron expression/.test(cron)));
}
{
  // R7 (revue finale 7.19) : le tableau des genres de _track-resource nomme chaque genre que connaît le
  // manifeste (KNOWN_KINDS de manifest.mjs) ; il ignorait ceux qu'écrivent les façades de la zone, de
  // l'envoi et la clé d'IA. Ceux qu'écrit une façade y sont dits « jamais à la main ». Le genre qu'un
  // module de stockage déclare pour une version antérieure (son meta.manifest.kinds) est couvert par la
  // ligne du stockage, qui ne peut pas l'écrire : c'est le nom d'un fournisseur scellé (le cliquet).
  const track = read("skills/_track-resource/SKILL.md");
  const known = [...(/const KNOWN_KINDS = \[([\s\S]*?)\];/.exec(read("scripts/manifest/manifest.mjs"))?.[1] ?? "").matchAll(/"([a-z0-9-]+)"/g)].map((m) => m[1]);
  const storage = join(ROOT, "scripts", "storage", "providers");
  const older = existsSync(storage)
    ? readdirSync(storage).flatMap((p) => {
        const file = join(storage, p, "index.mjs");
        const kinds = existsSync(file) ? (/kinds:\s*\[([^\]]*)\]/.exec(readFileSync(file, "utf8"))?.[1] ?? "") : "";
        return [...kinds.matchAll(/"([a-z0-9-]+)"/g)].map((m) => m[1]);
      })
    : [];
  const rows = track.split("\n").filter((l) => /^\| `[a-z0-9-]+`/.test(l));
  const named = rows.map((l) => /^\| `([a-z0-9-]+)`/.exec(l)[1]);
  const missing = known.filter((k) => !named.includes(k) && !older.includes(k));
  check(`le tableau de _track-resource nomme chaque genre que connaît le manifeste (revue finale 7.19)${missing.length ? ` ; manquent : ${missing.join(", ")}` : ""}`, known.length >= 15 && missing.length === 0);
  const byFacade = ["dns-record", "email-domain", "email-key"].map((k) => rows.find((l) => l.startsWith(`| \`${k}\``)) ?? "");
  check("... et ceux qu'écrit une façade y sont dits jamais à la main (revue finale 7.19)", byFacade.every((l) => /never by hand/.test(l)));
}
{
  // R7 (revue finale 7.21) : la colonne « Used by » de _detect-project-root ne nomme que des skills de
  // ce harnais (elle citait `_create-*-worker`, des skills disparues, et l'administrateur trois skills
  // qu'il n'a pas). Une cellule faite de noms de skills (séparés par des virgules, une précision entre
  // parenthèses permise) est lue nom par nom.
  const detect = read("skills/_detect-project-root/SKILL.md");
  const lists = detect
    .split("\n")
    .filter((l) => /^\| `[A-Z_]+` \|/.test(l))
    .map((l) => l.split("|")[3]?.trim() ?? "")
    .map((cell) => cell.split(",").map((part) => part.trim().replace(/\s*\(.*\)$/, "")))
    .filter((names) => names.every((n) => /^_?[a-z][a-z0-9*]*(?:-[a-z0-9*]+)+$/.test(n)));
  const unknown = lists.flat().filter((n) => !has(`skills/${n}/SKILL.md`));
  check(`_detect-project-root ne cite que des skills de ce harnais (revue finale 7.21)${unknown.length ? ` ; inconnues : ${unknown.join(", ")}` : ""}`, lists.length >= 1 && unknown.length === 0);
}
{
  // 4.14 : les restes d'étapes et les commentaires périmés de la zone (l'horloge et les processus).
  const stale = [];
  const lit = (rel, ...bad) => {
    if (!has(rel)) return;
    const text = read(rel);
    for (const b of bad) if (b.test(text)) stale.push(`${rel}: ${b}`);
  };
  lit("scripts/clock/providers/cloudflare-worker/index.mjs", /step 8k/, /\*\/\n\/\*\* The page where the account's token is made/);
  lit("scripts/clock/providers/scaleway-jobs/index.mjs", /the alert channel left to try/);
  lit("scripts/clock/providers/scaleway-jobs/SETUP.md", /has not been tried for real yet/);
  lit("scripts/clock/providers/scaleway-jobs/watch/clock-watch.mjs", /this clock has no alert channel of its own/);
  lit("scripts/clock/runtime/jobs.js", /npx wrangler deploy/);
  // 4.14 d: the alert address borrowed from a job, said as the rule where the clock's channel is.
  lit("scripts/clock/runtime/worker.js", /borrowed like a ping job's/, /a job config with recipient\/senderEmail/, /config optional: without one, the/, /ping and\n\/\/\s+snapshot jobs borrow/);
  lit("scripts/process/process.mjs", /deploy --process <name> \[--ref <branch>/);
  lit("scripts/process/providers/scaleway/index.mjs", /lot 7/, /Until then/);
  lit("scripts/process/providers/scaleway/SETUP.md", /the forge's lot/, /until the harness carries that build/, /The image is built by the forge's continuous integration/);
  // Les notes de travail (`_outils/`) ne sont pas livrées : les modules de l'horloge et des
  // processus n'y renvoient plus (les contrats figés, eux, attendent une décision).
  const zone = [];
  const walk = (rel) => {
    if (!has(rel)) return;
    for (const name of readdirSync(join(ROOT, rel))) {
      const r = `${rel}/${name}`;
      if (statSync(join(ROOT, r)).isDirectory()) walk(r);
      else if (/\.(?:mjs|js|md)$/.test(name)) zone.push(r);
    }
  };
  walk("scripts/clock/providers");
  walk("scripts/clock/runtime");
  walk("scripts/process/providers");
  for (const rel of zone) if (/_outils\//.test(read(rel))) stale.push(`${rel}: _outils/`);
  check("l'horloge et les processus : plus de restes d'étapes ni de commentaire périmé, aucun renvoi aux notes non livrées dans leurs modules (revue finale 4.14)", stale.length === 0 && zone.length > 0);
  if (stale.length) console.log(`     ${stale.join("\n     ")}`);
}
if (HARNESS === "hypervibe") {
  // 4.4 : les commandes que donne une fiche (celle du veilleur) gardent l'horloge de la machine.
  const start = startText(ROOT);
  const quotas = read("skills/quotas/SKILL.md");
  check("/start et /quotas : les commandes de l'horloge que donne une fiche portent --machine aussi (revue finale 4.4)", /Every command of the clock here carries `--machine`, those a section of its sheet gives included/.test(start) && /`--machine`, on every call here and on those the watch's sheet gives/.test(quotas));
}
if (HARNESS === "hypervibe-enterprise-admin") {
  // The skill and its versions for the other hosts (Codex, Antigravity) say the same.
  const versions = ["SKILL.md", "SKILL.codex.md", "SKILL.antigravity.md"].filter((f) => has(`skills/_create-routine/${f}`)).map((f) => read(`skills/_create-routine/${f}`));
  check("_create-routine (administrateur) : « ni horloge », comme le collaborateur, jamais le mot d'un fournisseur, dans ses versions pour les autres hôtes aussi (revue finale 4.15 b)", versions.length === 3 && versions.every((routine) => /\(no clock, no project, no shared key\)/.test(routine) && !/no worker/.test(routine)));
}

// ── Every harness: the site's production address is read at its host, never in a .env (revue
//    finale, zone 3, 3.M1, 3.9 ; zone 8, 8.4 ; décision 3) ───────────────────────────────────────
// The local .env keeps the development address (http://localhost:3000): a skill that took the
// production address there audited localhost, or gave Stripe a live webhook on it. Every skill that
// needs it reads it at the host (host.mjs address), and none looks for it in a .env.
{
  const fromEnv = [];
  for (const name of readdirSync(join(ROOT, "skills"))) {
    const rel = `skills/${name}/SKILL.md`;
    if (!has(rel)) continue;
    const t = read(rel);
    const taken = [
      /grep[^\n]*\^NEXT_PUBLIC_(?:APP|SITE)_URL=/,
      /NEXT_PUBLIC_(?:APP|SITE)_URL`?(?: variable)? in `\.env`/,
      /NEXT_PUBLIC_(?:APP|SITE)_URL`? in the project's env/,
      /(?:host name of|value of the project's|Check|\(use|typically) `NEXT_PUBLIC_APP_URL`/,
      /<NEXT_PUBLIC_APP_URL>/,
    ].filter((re) => re.test(t));
    if (taken.length) fromEnv.push(`${rel} (${taken.map(String).join(" ")})`);
  }
  check(`aucune skill ne prend l'adresse de production dans un .env, qui garde l'adresse de développement (revue finale 3.9, 8.4, décision 3)${fromEnv.length ? ` : ${fromEnv.join(" ; ")}` : ""}`, fromEnv.length === 0);
  const readers = ["seo-perf", "eco-audit", "accessibility", "add-stripe", "add-analytics", "add-google-auth", "add-storage", "add-cron", "rgpd-audit"].filter((s) => has(`skills/${s}/SKILL.md`));
  const blind = readers.filter((s) => !/host\.mjs" address|"\$HOST" address/.test(read(`skills/${s}/SKILL.md`)));
  check(`... chaque skill qui en a besoin la lit chez l'hébergeur (host.mjs address)${blind.length ? ` : manque dans ${blind.join(", ")}` : ""}`, readers.length > 0 && blind.length === 0);
  if (has("skills/add-domain/SKILL.md")) {
    const push = read("skills/add-domain/SKILL.md").split("\n").filter((l) => /push-env-vars\.mjs"/.test(l) && /NEXT_PUBLIC_APP_URL=https:\/\//.test(l));
    check("/add-domain pousse l'adresse du domaine chez l'hébergeur seul (production et prévisualisations) : le .env local garde l'adresse de développement (décision 3)", push.length === 1 && push.every((l) => /--no-local/.test(l) && /--target=production,preview/.test(l)));
  }
}

// ── Every harness: a site is redeployed from the branch the forge says, never `main` assumed (revue
//    finale 3.14, 4.M3) ─────────────────────────────────────────────────────────────────────────────
// The production branch is the repository's default branch, read at the forge: a project adopted
// with another default branch was redeployed from a branch that does not exist, or an empty commit
// went to a branch that does not reach production.
{
  const assumed = [];
  for (const name of readdirSync(join(ROOT, "skills"))) {
    const rel = `skills/${name}/SKILL.md`;
    if (!has(rel)) continue;
    const t = read(rel);
    if (/deploy --ref main\b/.test(t) || /empty commit on `main`/.test(t) || /`--folder <[A-Za-z_-]+>` in place of `--ref main`/.test(t)) assumed.push(rel);
  }
  check(`aucune skill ne redéploie depuis « main » écrit en dur : la branche principale se lit chez la forge (revue finale 3.14, 4.M3)${assumed.length ? ` : ${assumed.join(", ")}` : ""}`, assumed.length === 0);
  if (HARNESS === "hypervibe") {
    const readsBranch = ["add-domain", "add-email", "rotate-secret", "_push-env-vars", "add-stripe"].filter((s) => !/`defaultBranch`/.test(read(`skills/${s}/SKILL.md`)) || !/<defaultBranch>/.test(read(`skills/${s}/SKILL.md`)));
    check(`... et les skills qui redéploient la lisent (\`defaultBranch\` de setup-ci.mjs status)${readsBranch.length ? ` : manque dans ${readsBranch.join(", ")}` : ""}`, readsBranch.length === 0);
    const boot = read("skills/bootstrap/SKILL.md");
    check("/bootstrap, 8b : un délai sans déploiement chez une chaîne en place se lit à la forge, jamais une application à réautoriser ni un déploiement direct (revue finale 3.11)", /\*\*`ready`\*\* \(the repository's automation deploys the site, at a host that runs an image or once `\/add-collab` set it up\): there is no application of the host to authorize, and nothing is deployed from this machine/.test(boot) && /deploy --ref <defaultBranch> --environment production/.test(boot));
  }
  if (has("scripts/host/providers/vercel/SETUP.md")) {
    const sheet = read("scripts/host/providers/vercel/SETUP.md");
    const section = sheet.slice(sheet.indexOf("{#deploy-without-repository}"), sheet.indexOf("\n## ", sheet.indexOf("{#deploy-without-repository}")));
    check("fiche Vercel : un site que déploient les automatismes de son dépôt ne se déploie jamais depuis un dossier (revue finale 3.14)", /is never deployed from a folder/.test(section) && /Push a commit on the repository's default branch instead/.test(section));
  }
}

// ── /bootstrap names every code its script prints (revue finale 3.16) ─────────────────────────────
// A code the skill does not name fell into « T3/shadcn drift »; a local build that failed without
// the handoff banner left the watcher running until its own timeout.
if (has("scripts/bootstrap-init.mjs")) {
  const script = read("scripts/bootstrap-init.mjs");
  const skill = read("skills/bootstrap/SKILL.md");
  const codes = [...new Set([...script.matchAll(/[`"']((?:HOST|REPO|DB_TARGET)_[A-Z_]+):/g)].map((m) => m[1]))];
  const unnamed = codes.filter((c) => !skill.includes(c));
  check(`/bootstrap nomme chaque code que son script imprime (revue finale 3.16)${unnamed.length ? ` : manque ${unnamed.join(", ")}` : ""}`, codes.length > 0 && unnamed.length === 0);
  if (HARNESS === "hypervibe") {
    const build = script.slice(script.indexOf("function localBuild()"), script.indexOf("\n}\n", script.indexOf("function localBuild()")));
    const steps = (script.slice(script.indexOf("const STEPS = ["), script.indexOf("];", script.indexOf("const STEPS = ["))).match(/^\s+"[A-Za-z0-9]+",$/gm) ?? []).length;
    // The call itself, never the comment above it that names fail() (a mutant that printed the error
    // and went on was read as passing).
    check("... un build local en échec passe par fail(), le bandeau qu'attend le veilleur, et la skill compte les étapes du script", /if \(res\.status !== 0\) \{[\s\S]*?^\s*fail\(\s*`Local build failed/m.test(build) && !/process\.exit\(1\)/.test(build) && steps > 0 && skill.includes(`Completed (X/${steps})`));
  }
}

// ── A skill that sends to the « Communication » rule carries it (revue finale 3.23) ─────────────
// Twenty-eight skills of the Enterprise harnesses said « (voir Communication) » without the section, the rule of
// the person's language with it.
{
  const without = readdirSync(join(ROOT, "skills"))
    .filter((s) => has(`skills/${s}/SKILL.md`))
    .filter((s) => {
      const t = read(`skills/${s}/SKILL.md`);
      const refers = /\(see Communication\)|Communication rule/;
      return refers.test(t) && !/^## Communication\r?$/m.test(t);
    });
  check(`chaque skill qui renvoie à la règle Communication en a la section (revue finale 3.23)${without.length ? ` : manque dans ${without.join(", ")}` : ""}`, without.length === 0);
  if (has("skills/_create-workflow/SKILL.md") && HARNESS === "hypervibe") {
    const wf = read("skills/_create-workflow/SKILL.md");
    check("_create-workflow : la fin d'une exécution vient de l'horloge de la base, comme son début (24/12/2026)", /finishedAt = status === "running" \? null : sql`now\(\)`/.test(wf) && /startedAt: [^\n]*defaultNow\(\)/.test(wf) && !/finishedAt[^\n]*new Date\(\)/.test(wf));
  }
  if (HARNESS === "hypervibe") check("bootstrap-init.mjs (solo, en anglais) renvoie à « Step 3 » de sa skill, jamais à « Étape 3 » (revue finale 3.23)", !/Étape 3/.test(read("scripts/bootstrap-init.mjs")) && /bootstrap SKILL \(Step 3\)/.test(read("scripts/bootstrap-init.mjs")));
}

// ── The collaborator's /bootstrap says where its machine's database lands (revue finale 3.10) ──
if (HARNESS === "hypervibe-enterprise-collab") {
  const boot = read("skills/bootstrap/SKILL.md");
  check(
    "/bootstrap (collaborateur) : la base de production ou une base inconnue dites (DB_TARGET_PRODUCTION, DB_TARGET_UNKNOWN), rien de poussé depuis le poste à l'Étape 6, et les deux remèdes d'une base absente (revue finale 3.10)",
    /### Warning: this machine's database is not your sandbox database \(`DB_TARGET_PRODUCTION`, `DB_TARGET_UNKNOWN`\)/.test(boot) &&
      /push them to your sandbox database only: when the bootstrap said `DB_TARGET_PRODUCTION` or `DB_TARGET_UNKNOWN`/.test(boot) &&
      /\(your administrator runs `\/onboard-collab` for you\), or the project has no database yet \(your administrator adds it with `\/add-db`\)/.test(boot),
  );
}

// ── R6 (passe avant le lot 9, 25/10/2026) : les skills produit (zone 8), D2, D4, décisions 22, 23 ──
// Ce que la revue de la zone 8 a trouvé dans le texte des skills, là où aucun script ne le porte.
{
  // Toutes les skills publiques (celles que la personne tape, sans « _ ») ont leur entrée dans les deux README
  // (revue finale 8.20, étendue en R8 : R6 avait relevé d'autres oublis que les quatre du constat).
  const publiques = readdirSync(join(ROOT, "skills")).filter((s) => !s.startsWith("_") && has(`skills/${s}/SKILL.md`));
  // Une entrée de la liste (une ligne de tableau ou une puce qui la nomme en tête), pas une mention :
  // /add-push-notification cite /add-pwa, qui pouvait manquer à la liste sans que rien ne le dise.
  const listed = (text, s) => text.split(/\r?\n/).some((l) => l.startsWith(`| \`/${s}\` |`) || l.startsWith(`- **\`/${s}\`**`));
  const unnamed = ["README.md", "README.fr.md"].flatMap((r) => publiques.filter((s) => !listed(read(r), s)).map((s) => `${r} /${s}`));
  check(`les README ont une entrée pour chacune des ${publiques.length} skills publiques (revue finale 8.20, R8)${unnamed.length ? ` : manque ${unnamed.join(", ")}` : ""}`, publiques.length > 20 && unnamed.length === 0);
  // Et aucune sauvegarde promise sans réserve par la mise à jour : Claude Desktop l'efface de lui-même.
  if (has("skills/update-hypervibe-code/SKILL.md")) {
    const ligne = (r) => read(r).split(/\r?\n/).find((l) => l.startsWith("| `/update-hypervibe-code` |")) ?? "";
    check("les README ne promettent pas la sauvegarde de /update-hypervibe sous Claude Desktop (3.4.21)", /Claude Desktop/.test(ligne("README.md")) && /Claude Desktop/.test(ligne("README.fr.md")));
  }
  // Une ancre de la fiche de l'hébergeur qu'une skill cite existe dans la fiche de CHAQUE module
  // d'hébergeur (revue finale 8.16 : `#dashboard`, absent de la fiche Scaleway jusqu'à R1c). Lue près
  // des mots qui désignent cette fiche, en anglais comme en français.
  const NEAR_SHEET = /(?:fiche (?:de mise en place )?de l'hébergeur|host's (?:setup )?sheet|setup sheet of the host|sheet of the site's host)/;
  const citedAnchors = (text) =>
    text.split(/\r?\n/).flatMap((l) => [...l.matchAll(/`#([a-z0-9-]+)`/g)].filter((m) => NEAR_SHEET.test(l.slice(Math.max(0, m.index - 120), m.index + 120))).map((m) => m[1]));
  const hostSheets = has("scripts/host/providers") ? readdirSync(join(ROOT, "scripts/host/providers")).filter((p) => has(`scripts/host/providers/${p}/SETUP.md`)).map((p) => [p, read(`scripts/host/providers/${p}/SETUP.md`)]) : [];
  const absentAnchors = [];
  for (const name of readdirSync(join(ROOT, "skills"))) {
    if (!has(`skills/${name}/SKILL.md`)) continue;
    for (const a of new Set(citedAnchors(read(`skills/${name}/SKILL.md`)))) {
      for (const [p, sheet] of hostSheets) if (!sheet.includes(`{#${a}}`)) absentAnchors.push(`${name} #${a} (${p})`);
    }
  }
  check(`chaque ancre de la fiche de l'hébergeur citée par une skill existe dans la fiche de chaque module d'hébergeur (revue finale 8.16)${absentAnchors.length ? ` : ${absentAnchors.join(", ")}` : ""}`, hostSheets.length > 0 && absentAnchors.length === 0);
  check("... témoin : une ancre citée près de la fiche de l'hébergeur est lue, une ancre ailleurs ne l'est pas", citedAnchors("the section `#dashboard` of the host's setup sheet").join() === "dashboard" && citedAnchors("la section `#tableau` de la fiche de l'hébergeur").join() === "tableau" && citedAnchors("the zone's sheet, section `#records`").length === 0);
  if (has("scripts/setup-i18n.mjs")) {
    const i18n = read("scripts/setup-i18n.mjs");
    check("setup-i18n.mjs ne prétend plus créer src/middleware.ts : il le laisse à Claude (revue finale 8.18)", !/creates src\/middleware\.ts ONLY if absent/.test(i18n) && /the script never writes src\/middleware\.ts/.test(i18n));
  }
}
if (HARNESS === "hypervibe") {
  const clean = read("skills/clean/SKILL.md");
  check("/clean (solo) : ce qui touche la base attend que le dossier partagé soit libre, le reste se fait dans le dossier à part, sans $BRANCH_URL (revue finale 8.3)", /keep that part for the moment the shared folder is free, do the rest \(files, code, dependencies\) in the separate folder/.test(clean) && !/\$BRANCH_URL/.test(clean));
  check("... les variables que l'hébergeur ajoute sous son préfixe gardées (injectedEnvPrefixes), le logUrl seulement quand l'hébergeur en donne un (revue finale 8.9, 8.16)", (clean.match(/injectedEnvPrefixes/g) ?? []).length >= 2 && /its `logUrl`, when the host gives one/.test(clean));
  check("_setup-indexnow rend la main à /geo, qui continue avec 3i, et add-i18n ne renvoie plus à une Étape 8 absente (revue finale 8.16)", /continues with 3i\)/.test(read("skills/_setup-indexnow/SKILL.md")) && /^### 3i - /m.test(read("skills/geo/SKILL.md")) && !/Step 8 verification/.test(read("skills/add-i18n/SKILL.md")));
  const map = read("skills/add-map/SKILL.md");
  check("/add-map (solo) écrit son bloc du CLAUDE.md en anglais, comme les autres skills du solo (revue finale 8.13, décision 16)", /heading "## Maps - MapLibre \+ OpenFreeMap"/.test(map) && !/## Cartes/.test(map) && /`- \*\*Maps\*\*: MapLibre GL JS/.test(map));
  check("_pull-env-vars (solo) : les adresses propres du site jamais fusionnées dans .env.local (décision 3, comme la 23)", /The site's own addresses \(`NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_BASE_URL`, `AUTH_URL`, `NEXTAUTH_URL`\) are never merged either/.test(read("skills/_pull-env-vars/SKILL.md")));
  check("/delete-project (solo) : une section sans compte sur ce poste ni rien du projet qui y pointe, dans son dossier ou ses espaces de travail, est dite `skipped`, jamais une erreur (D5, corrective 3.4.17)", /`upstash`, `db`, `host` or `storage` when this machine holds no account there AND nothing of the project points to it, in its folder or its workspaces \(`apps\/\*`, `packages\/\*`\)/.test(read("skills/delete-project/SKILL.md")));
}
if (HARNESS === "hypervibe-enterprise-collab") {
  const clean = read("skills/clean/SKILL.md");
  check("/clean (collaborateur) : injectedEnvPrefixes cité avec injectedEnv, et les sauvegardes faites par l'horloge de l'organisation, plus le Worker db-backup (revue finale 8.9, 8.18)", (clean.match(/injectedEnvPrefixes/g) ?? []).length >= 2 && /\*\*organisation's database backups\*\* \(taken by its clock, which the administrator manages\)/.test(clean) && !/db-backup/.test(clean));
  const push = read("skills/add-push-notification/SKILL.md");
  check("add-push-notification (collaborateur) : le sujet est une adresse que quelqu'un lit, jamais composée depuis le domaine, comme le solo (revue finale 8.6)", /VAPID_SUBJECT=mailto:<project contact email>/.test(push) && /Never an address composed from the domain/.test(push) && !/mailto:contact@<domain>/.test(push));
  check("/geo (collaborateur) ne fait plus lancer /geo à l'administrateur, qui ne l'a pas, et /spec attribue Google et GitHub à l'administrateur (revue finale 8.10)", !/\(ou `\/geo`\)|\(or `\/geo`\)/.test(read("skills/geo/SKILL.md")) && /the administrator can add Google or GitHub after the bootstrap \(`\/add-google-auth`, `\/add-github-auth`, on their side\)/.test(read("skills/_spec/SKILL.md")));
  check("_setup-indexnow (collaborateur) rend la main à /geo, qui continue avec 3i (revue finale 8.16)", /continues with 3i\)/.test(read("skills/_setup-indexnow/SKILL.md")) && /^### 3i - /m.test(read("skills/geo/SKILL.md")));
  check("/seo (collaborateur) annonce la lecture de l'adresse, un passage des automatismes du dépôt (revue finale 8.20)", /host\.mjs" address` \(one run of the project repository's automations, 30 to 60 s: announce it\)/.test(read("skills/seo/SKILL.md")));
  const map = read("skills/add-map/SKILL.md");
  check("/add-map (collaborateur) pousse le schéma sur sa base d'essai seulement, après schema-drift.mjs (revue finale 8.14)", /only on your sandbox database\*\* \(`HYPERVIBE_DB_TARGET=sandbox`/.test(map) && /schema-drift\.mjs/.test(map));
  const security = read("skills/security/SKILL.md");
  check("/security (collaborateur) a le contrôle 1m du solo (appels de modèle hors de la brique IA), la navigation passée en 1n (revue finale 8.14)", /^### 1m - Model calls outside the AI brick \(informative, never blocking\)/m.test(security) && /^### 1n - Navigation driven by the URL/m.test(security));
  check("setup-role.mjs (collaborateur) efface son fichier temporaire par rmSync, jamais par un rm du shell (revue finale 8.14)", /rmSync\(tmpFile, \{ force: true \}\)/.test(read("scripts/setup-role.mjs")));
  const pull = read("skills/pull-project-secrets/SKILL.md");
  check("/pull-project-secrets : les adresses du site ne sont jamais fusionnées, le poste garde son adresse de développement, et l'ouverture comme le récapitulatif le disent (décision 23)", /For the \*\*site's addresses\*\* \(`NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_SITE_URL`, `AUTH_URL`…\) → they are \*\*never\*\* merged/.test(pull) && /except the site's address, which your machine keeps/.test(pull) && !/a local address for example|for example a local address/.test(pull) && !/`NEXT_PUBLIC_SITE_URL`… \*\(adapt\)\*/.test(pull));
  check("... et ses deux pages aussi (décision 23)", /sauf l’adresse du site, qui reste celle de votre poste/.test(read("skills/pull-project-secrets/DOC.fr.md")) && /except the site's address, which stays your machine's/.test(read("skills/pull-project-secrets/DOC.md")));
}
if (HARNESS !== "hypervibe") {
  check("_pull-env-vars (Enterprise) : les adresses propres du site jamais fusionnées dans .env.local (décision 23)", /The site's own addresses \(`NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_BASE_URL`, `AUTH_URL`, `NEXTAUTH_URL`\) are never merged into it/.test(read("skills/_pull-env-vars/SKILL.md")));
}
// /add-stripe, solo et collaborateur (revue finale 8.7, 8.8, 8.15, 8.M2, 8.M5).
if (has("skills/add-stripe/SKILL.md")) {
  const stripe = read("skills/add-stripe/SKILL.md");
  // Le collaborateur redéploie la production par la forge (relance du passage, suivi par wait-run), le
  // solo par la façade de l'hébergeur ; les deux en anglais depuis R7b-2.
  const collab = HARNESS === "hypervibe-enterprise-collab";
  check("/add-stripe : le passage en live est l'Étape 13, ses sous-étapes numérotées 13.x, plus aucun 10.x (revue finale 8.16)", /^### 13\.1 - /m.test(stripe) && /^### 13\.9 - /m.test(stripe) && !/^### 10\.\d/m.test(stripe));
  check(
    "... la production est redéployée avec les clés live avant tout vrai paiement (13.5 bis), par la branche que dit la forge, et le CLAUDE.md attend ce redéploiement, plus un git push (revue finale 8.7)",
    /^### 13\.5 bis - Redeploy production, so the site runs with the live keys/m.test(stripe) && (collab ? /wait-run --id "<RUN>"/ : /deploy --ref <defaultBranch>/).test(stripe) && /once that redeploy has landed/.test(stripe),
  );
  check("... une liste des webhooks live ratée s'arrête (LIVE_WH=list_failed), jamais prise pour une absence (revue finale 8.8)", /stripe webhook_endpoints list --limit 50 2>\/dev\/null\) \|\| \{ echo "LIVE_WH=list_failed"; exit 0; \}/.test(stripe) && /`LIVE_WH=list_failed`/.test(stripe));
  check("... le webhook live se relit (webhook_endpoints retrieve), jamais par stripe trigger avec la clé live, et --webhook-endpoint n'est pas une option de trigger (revue finale 8.M5)", /STRIPE_API_KEY="\$SK_LIVE" stripe webhook_endpoints retrieve <wh_id>/.test(stripe) && !/STRIPE_API_KEY="\$SK_LIVE" stripe trigger/.test(stripe) && !/--webhook-endpoint/.test(stripe));
  check("... le menu dit le mode du poste et celui de la production, jamais le seul mode du .env local (revue finale 8.M2)", /\(this machine: \*\*\$stripe_mode\*\*; production: \*\*<the mode the CLAUDE\.md line says>\*\*\)/.test(stripe));
}
if (HARNESS === "hypervibe-enterprise-admin") {
  const skills = ["add-github-auth", "add-google-auth", "add-analytics"].map((s) => [s, read(`skills/${s}/SKILL.md`)]);
  const blind = skills.filter(([, t]) => !/host\.mjs" vars list --project-dir "\$WORKDIR"/.test(t) || /check-deps\.mjs[^\n]*\$WORKDIR/.test(t)).map(([s]) => s);
  check(`/add-github-auth, /add-google-auth et /add-analytics de l'administrateur lisent les variables du site chez l'hébergeur, plus check-deps sur la copie clonée qui n'a pas de .env (revue finale 8.1)${blind.length ? ` : ${blind.join(", ")}` : ""}`, blind.length === 0);
  check("... un compte en mode admin seul se lit à ADMIN_PASSWORD_HASH_PROD en production, la connexion de base à AUTH_SECRET ou NEXTAUTH_SECRET (revue finale 8.1)", skills.slice(0, 2).every(([, t]) => /\*\*If `ADMIN_PASSWORD_HASH_PROD` is in production\*\*/.test(t) && /neither `AUTH_SECRET` nor `NEXTAUTH_SECRET` in production\*\*/.test(t)));
  check("... les trois notes d'implémentation datent l'ancien automatisme de la dernière version qui l'avait, la 2.5.0 (revue finale 8.11, R8)", skills.every(([, t]) => /Up to 2\.5\.0, it triggered the repository's automation/.test(t)));
  const github = skills[0][1];
  const google = skills[1][1];
  const analytics = skills[2][1];
  check("/add-github-auth : les étapes 4d à 4f, renvoyées en ligne à l'Étape 5bis, plus de 4g (revue finale 8.16)", /of steps 4d to 4f are made/.test(github) && /sent back online at Step 5bis/.test(github) && !/4g\b/.test(github));
  check("/add-google-auth : le bouton par setup-oauth-button.mjs --provider google, le CLAUDE.md mis à jour avant la remise en ligne (Étape 9 bis) (revue finale 8.17)", /setup-oauth-button\.mjs" --web-dir "\$WEB_DIR" --provider google/.test(google) && google.indexOf("## Step 9 bis - Update the project's memory (CLAUDE.md)") > 0 && google.indexOf("## Step 9 bis") < google.indexOf("## Step 10 - "));
  check("/add-analytics (administrateur) met à jour le CLAUDE.md du projet dans la copie, avant de la renvoyer (revue finale 8.17)", /^### Update the project's memory \(CLAUDE\.md\)/m.test(analytics) && analytics.indexOf("### Update the project's memory (CLAUDE.md)") < analytics.indexOf("### 7.b - "));
  check("/add-google-auth : le coffre de l'organisation par sa façade (ORG), plus de BWORG ni de « plan Teams » (revue finale 8.18)", /ORG="\$\{CLAUDE_SKILL_DIR\}\/\.\.\/\.\.\/scripts\/vault\/org\.mjs"/.test(google) && !/BWORG/.test(google) && !/Teams plan|plan Teams/.test(google));
  check("/add-google-auth : les clés Google rangées sous GOOGLE_OAUTH dans l'espace du projet, et le collaborateur envoyé à /pull-project-secrets (revue finale 8.2)", /put-secret "Projet - <projet>" GOOGLE_OAUTH --stdin/.test(google) && /\/pull-project-secrets/.test(google));
  check("/new-project : une erreur qui nomme une procédure se lit et se suit, elle ne renvoie plus à /start, aux étapes 1 et 2 (D2)", (read("skills/new-project/SKILL.md").match(/An error that names a \*\*procedure\*\*/g) ?? []).length >= 2);
  const email = read("skills/add-email/SKILL.md");
  check("/add-email (administrateur) : l'espace du projet créé d'abord, et sans coffre partagé la clé va sur le site seul (--site-only), la copie de la fenêtre gardée (D4)", /org\.mjs" create-project-space "\$PROJET"/.test(email) && /deliver-email-key "\$PROJET" --repo "<repository>" --provider <PROVIDER> --item "\$ITEM" --site-only/.test(email) && /is \*\*not\*\* removed/.test(email));
  check("/new-project et /rotate-tokens inscrivent l'échéance de la clé du site sur l'horloge de l'organisation (décision 22)", /\*\*The site key's expiry\.\*\* The answer of command 1 carries `expiresAt`/.test(read("skills/new-project/SKILL.md")) && /"task":"expiry-ci-key","kind":"expiry"/.test(read("skills/new-project/SKILL.md")) && /\*\*The site keys' expiry\*\*: each project handled carries `siteKey\.expiresAt`/.test(read("skills/rotate-tokens/SKILL.md")) && /"task":"expiry-ci-key"/.test(read("skills/rotate-tokens/SKILL.md")));
}

// /security, solo and collaborator (the corrective 3.4.17 / 2.4.16, reported in R7c): the admin pages
// protected by their layout only (audit of 26/10/2026), the server actions, the data a client module
// carries, costly work behind an open door, an old site's X-XSS-Protection (looked for in the host's
// own file too, said by its module: never a provider's file named in the skill), the 2026 advisories
// and the versions to ask for, a form that emails the address it was given, the incoming email an
// agent trusts, router.push on Next.js 15.5, and four levels. Both skills are in English (decision 16,
// the collaborator's since R7b-2, in the solo's words); the navigation is point 1n in both harnesses of
// the couture (the collaborator's 1m since R6 is the model calls).
if (has("skills/security/SKILL.md")) {
  const s = read("skills/security/SKILL.md").replace(/\r\n/g, "\n");
  const section = (a, b) => s.slice(s.indexOf(a), b ? s.indexOf(b) : undefined);
  const b = section("### 1b", "### 1c");
  const e = section("### 1e", "### 1f");
  const g = section("### 1g", "### 1h");
  const h = section("### 1h", "### 1i");
  const k2 = section("### 1k", "### 1l");
  const n = section("### 1n");
  {
    check("/security : quatre niveaux, 🟠 et 🟡 en plus de 🔴 et ✅, dans la légende et dans le rapport (corrective 3.4.17)", /- 🟡 To improve/.test(s) && /- 🟠 Important/.test(s) && /> 🟠 \*\*Important \(X points\)\*\*/.test(s) && /> 🟡 \*\*To improve \(X points\)\*\*/.test(s) && !/> ⚠️ \*\*To improve/.test(s));
    check("... chaque point vaut pour un projet créé avant sa règle", /Every point applies to a project made before its rule existed/.test(s));
    check("/security 1b : le contrôle posé dans le seul layout, 🔴, page par page", /\*\*Access check placed in a layout only\*\*/.test(b) && /is 🔴, even when the layout checks/.test(b));
    check("... avec la preuve sans risque (la taille d'une 307 sans cookie), sans rien recopier", b.includes('curl -s -o /dev/null -w "%{http_code} %{size_download}\\n" https://<site>/admin/<page>') && /Never copy what comes back into the report/.test(b));
    check("... et le correctif : requireAdmin() en première ligne de chaque page, le middleware en première barrière", /`await requireAdmin\(\)` on the first line of every page/.test(b) && /a middleware as a first barrier/.test(b));
    check("/security 1b : les actions \"use server\" sans contrôle, 🟠 quand elles écrivent, 🟡 sinon, la connexion exceptée", /\*\*Server actions without a check\*\*/.test(b) && /🟠 when it writes, deletes, sends or purges a cache/.test(b) && /🟡 when it only reads/.test(b) && /sign-in action itself is public/.test(b));
    check("/security 1b : les données d'un module importé par un composant client, import \"server-only\"", /\*\*Personal data in a module that a client component imports\*\*/.test(b) && /import "server-only"/.test(b));
    check("/security 1b : un traitement coûteux sans session ni secret, 🔴", /\*\*Costly work behind an open door\*\*/.test(b) && /Without either: 🔴/.test(b));
    check("/security 1e : X-XSS-Protection cherché aussi dans ce que le site envoie, 🟡 (les sites anciens)", /curl -sI https:\/\/<site>\/ \| grep -i x-xss-protection/.test(e) && /flag it 🟡/.test(e));
    check("/security 1g : les avis de 2026 sur l'optimiseur d'images (SVG jusqu'à 15.5.27 et 16.4.0, AVIF avant 15.5.24)", /GHSA-2464-fhr4-w9xw/.test(g) && /up to 15\.5\.27 and from 16\.0\.0 to 16\.4\.0/.test(g) && /GHSA-2xp9-vwfh-vxw4/.test(g) && /before 15\.5\.24/.test(g) && /`images\.remotePatterns`/.test(g));
    check("... et les versions à demander : next 15.5.28 ou 16.4.1, next-auth 5.0.0-beta.32", /`next` 15\.5\.28 or later on the 15\.5 branch/.test(g) && /16\.4\.1 or later on the 16 branch/.test(g) && /`next-auth` 5\.0\.0-beta\.32 or later/.test(g));
    check("/security 1h : un formulaire public qui écrit à l'adresse saisie, 🟠", /\*\*A public form that emails the address it was given\*\*/.test(h) && /🟠\. Find it/.test(h));
    check("/security 1k : un agent qui se fie à l'expéditeur, les résultats d'authentification, 🟠 sans SPF ni DMARC strict", /\*\*Incoming email read by an agent or a script\*\*/.test(k2) && /`Authentication-Results`/.test(k2) && /`p=quarantine` or `p=reject`/.test(k2) && /🟠 when the expected sender's domain has no SPF record/.test(k2));
    check("/security 1n : toujours 🔴, et Next.js 15.5 dit sans garde contre javascript: dans router.push", /This is 🔴, never 🟠, whatever the version of Next\.js/.test(n) && /there is no guard against it in `router\.push` or `router\.replace` on the 15\.5 branch/.test(n));
    check("... aucune phrase de la skill ne prête cette garde au routeur de Next.js 15", !/(Next\.js 15|15\.5)[^.\n]*(blocks|refuses|filters out|guards)/i.test(s.replace(/there is no guard against it/g, "")));
    check("/security, corrections : le contrôle et le middleware par le module, la règle écrite dans le CLAUDE.md", /scripts\/admin-gate\.mjs" --web-dir <app folder>/.test(s) && /every page of `\(protected\)\/` starts with `await requireAdmin\(\)` before reading any data/.test(s));
  }
  // The host's own configuration file, said by its module (the ratchet: a provider's file is never
  // named in a skill), in the language-neutral part of the sentence.
  check("/security 1e : le fichier de l'hébergeur que porte le projet, dit par son module (host.mjs runtime, dans files), jamais nommé (corrective 3.4.17, report R7c)", /`node "\$\{CLAUDE_SKILL_DIR\}\/\.\.\/\.\.\/scripts\/host\/host\.mjs" runtime`/.test(e) && /`files`/.test(e) && !/vercel/i.test(e));
}

// ── R7b-2 (passe avant le lot 9, 26/10/2026) : les skills du collaborateur en anglais (décision 16) ──
{
  // L'annexe de /seo-perf que nomment /accessibility et /eco-audit existe sous ce nom (revue finale 8.13,
  // la moitié laissée par R6) : le collaborateur l'appelait « Annexe : Créer la clé PageSpeed Insights ».
  if (has("skills/seo-perf/SKILL.md")) {
    const perf = read("skills/seo-perf/SKILL.md");
    const named = ["accessibility", "eco-audit"].filter((s) => has(`skills/${s}/SKILL.md`)).map((s) => [s, /the "([^"\n]+)" appendix/.exec(read(`skills/${s}/SKILL.md`))?.[1]]);
    const lost = named.filter(([, title]) => !title || !perf.includes(`\n## Appendix: ${title}`));
    check(`l'annexe de /seo-perf que nomment /accessibility et /eco-audit existe sous ce nom (revue finale 8.13)${lost.length ? ` : ${lost.map(([s]) => s).join(", ")}` : ""}`, named.length === 2 && lost.length === 0);
  }
  if (HARNESS === "hypervibe-enterprise-collab") {
    const map = read("skills/add-map/SKILL.md");
    check("/add-map (collaborateur) écrit son bloc du CLAUDE.md en anglais, les mots du solo (revue finale 8.13, décision 16)", /heading "## Maps - MapLibre \+ OpenFreeMap"/.test(map) && /`- \*\*Maps\*\*: MapLibre GL JS/.test(map) && /\*\*Tile provider\*\*: OpenFreeMap \(free, no API key, no cookie, EU servers/.test(map));
  }
}
{
  // Les titres de section que les skills d'Enterprise écrivent dans le CLAUDE.md d'un projet sont en anglais
  // (arbitrage du 26/10/2026) ; un projet d'avant porte encore le titre français. La skill nomme cet ancien
  // titre (`formerly`), et _update-claude-md remplace la section sous le nouveau, jamais ne la double.
  if (HARNESS !== "hypervibe") {
    const upd = read("skills/_update-claude-md/SKILL.md");
    check(
      "_update-claude-md (Enterprise) : une section ou une ligne nomme son ancienne formulation (`formerly`), remplacée sur place sous la nouvelle, jamais doublée (R7b-2)",
      /> - formerly: `## Produits Stripe`/.test(upd) &&
        /Found only under a former heading[^\n]*\*\*replace that section in place\*\*[^\n]*Never add a second section next to it/.test(upd) &&
        /Found under both[^\n]*remove the one under the former heading/.test(upd) &&
        /or starts with the former wording the caller names \(`formerly`\)[^\n]*\*\*replace\*\* it with the new line, in place/.test(upd),
    );
    const FORMERLY = {
      "hypervibe-enterprise-collab": [
        ["install-project", "## Organisation project (Hypervibe Code Enterprise)", "## Projet d'équipe (Hypervibe Team)"],
        ["install-project", "## Organisation project (Hypervibe Code Enterprise)", "## Projet d'équipe (Hypervibe Enterprise)"],
        ["install-project", "## Organisation project (Hypervibe Code Enterprise)", "## Organisation project (Hypervibe Enterprise)"],
        ["add-stripe", "## Stripe products", "## Produits Stripe"],
        ["add-stripe", "## Switch Stripe to live mode (production)", "## Passer Stripe en mode live (production)"],
        ["_setup-auth-admin", "## Changing the admin password in production", "## Changer le mot de passe admin en production"],
        ["_setup-auth-users", "## User authentication", "## Authentification utilisateurs"],
        ["_setup-2fa-admin", "## Two-factor authentication (2FA)", "## Double authentification (2FA)"],
        ["_setup-2fa-users", "## Two-factor authentication (2FA)", "## Double authentification (2FA)"],
        ["add-map", "## Maps - MapLibre + OpenFreeMap", "## Cartes - MapLibre + OpenFreeMap"],
        ["add-storage", "## File storage - context", "## Stockage de fichiers - contexte"],
      ],
      "hypervibe-enterprise-admin": [["add-domain", "## Custom domain", "## Domaine personnalisé"]],
    }[HARNESS] ?? [];
    // Le nouveau titre là où la skill le passe (après « heading »), l'ancien nommé juste après lui.
    const missing = FORMERLY.filter(([s, now, before]) => {
      const t = read(`skills/${s}/SKILL.md`);
      const at = t.search(new RegExp(`(?:heading:?|section) [\`"]${now.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\`"]`));
      // 220 : la section de /install-project nomme trois anciens titres depuis Hypervibe Code Enterprise (3.5.0).
      const near = at < 0 ? "" : t.slice(at, at + now.length + 220);
      return at < 0 || !/formerly/.test(near) || !near.includes(before);
    });
    check(`chaque titre de section traduit nomme son ancien titre français, près du nouveau (R7b-2)${missing.length ? ` : ${missing.map(([s, n]) => `${s} ${n}`).join(", ")}` : ""}`, FORMERLY.length > 0 && missing.length === 0);
    // Aucun titre français ne reste, hors d'un ancien titre nommé comme tel : un titre `## ...` cité en code
    // ou entre guillemets, dont les mots sont français, qui n'est pas suivi ou précédé de près par
    // « formerly », « former heading » ou « earlier version ». Gardés exprès : `## Routines (opérateur)`, l'intitulé partagé
    // avec /add-automation du solo (R7b-1), et le repère `## Étape N` que /seo dit de ne jamais montrer.
    const KEPT = new Set(["## Routines (opérateur)", "## Étape N"]);
    const FRENCH_TITLE = /[àâäçéèêëîïôöùûüÿœ]|\b(?:de|des|du|le|la|les|et|utilisateurs|fichiers|personnalisé|produits|cartes|passer|changer)\b/i;
    const left = [];
    for (const s of readdirSync(join(ROOT, "skills")).filter((d) => has(`skills/${d}/SKILL.md`))) {
      const t = read(`skills/${s}/SKILL.md`);
      for (const m of t.matchAll(/[`"](## [^`"\n]+)[`"]/g)) {
        if (KEPT.has(m[1]) || !FRENCH_TITLE.test(m[1])) continue;
        const around = t.slice(Math.max(0, m.index - 160), m.index + m[0].length + 80);
        if (!/formerly|former heading|earlier version/.test(around)) left.push(`${s}: ${m[1]}`);
      }
    }
    check(`aucune skill d'Enterprise n'écrit plus de titre de section français dans un CLAUDE.md, hors d'un ancien titre nommé (R7b-2)${left.length ? ` : ${left.join(" ; ")}` : ""}`, left.length === 0);
  }
  if (HARNESS === "hypervibe-enterprise-collab") {
    // Ce qu'une skill relit de ses propres lignes : la formulation française d'un projet d'avant reconnue.
    const stripe = read("skills/add-stripe/SKILL.md");
    check("/add-stripe lit le mode de la production aussi dans la ligne française d'un projet d'avant, et la réécrit en anglais (R7b-2)", /`Actuellement en \*\*mode LIVE\*\*`, `Actuellement en \*\*mode TEST\*\*`; no such line: say the production mode is unknown/.test(stripe) && /`"Actuellement en \*\*mode TEST\*\*"`: the same line, rewritten in English/.test(stripe));
    check("/add-role met à jour la ligne des rôles sous sa formulation française d'avant (R7b-2)", /update the `User roles :` line with the new list \(formerly `Rôles utilisateurs :`/.test(read("skills/add-role/SKILL.md")));
  }
}
if (HARNESS === "hypervibe") {
  const pwa = read("skills/add-pwa/SKILL.md");
  check("/add-pwa (solo) écrit sa ligne du CLAUDE.md en anglais, comme le collaborateur (R7b-2)", /`- \*\*PWA\*\*: Serwist \(service worker, manifest, installable\); icons in/.test(pwa) && !/icônes dans/.test(pwa));
}

// ── La corrective 3.4.18 / 2.4.17, reportée en R7e : la réparation de l'espace admin des projets
// construits avant la 3.4.17 / 2.4.16, proposée par la mise à jour. Les deux skills sont en anglais
// (décision 16) ; la preuve en ligne passe par les modules de l'hébergeur et de la forge (le cliquet).
const reparation = (u, titre) => {
  const at = u.indexOf(titre);
  return at < 0 ? "" : u.slice(at, u.indexOf("\n## ", at + 3));
};
const etapeCommune = (step, label) => {
  check(`${label} : cherche les projets de la machine sans rien écrire, puis les liste en mots simples`, /repair-admin-gate\.mjs" --scan --cwd "\$\(pwd\)"/.test(step) && /It writes nothing/.test(step) && /`counts\.toFix \+ counts\.manual \+ counts\.review`/.test(step));
  check("... dit ce qui se passe aujourd'hui, en une phrase", /A page of the admin space can let its content be read by someone who asks for it without being signed in/.test(step));
  check("... l'accord avant toute écriture : tous les projets proposés, rien d'écrit avant la réponse", /offering every one of them \(a multiple choice when they fit in one question, otherwise the numbered list[^)]*\)\. \*\*Nothing is written before that answer\.\*\*/.test(step) && step.indexOf("Nothing is written before that answer") < step.indexOf("--write"));
  check("... les pages manual et review corrigées à la main par la règle de /security, le changement montré, sur un oui", /rule of `\/security` \(Step 3, point 2\)/.test(step) && /Show each change and apply it only on a yes/.test(step));
  check("... le middleware déjà là jamais remplacé, fusionné quand c'est sûr, sinon dit", /never replaced/.test(step) && /`\/\/ hypervibe:admin-gate` as its first line/.test(step) && /otherwise say in one sentence what is missing/.test(step));
  check("... la vérification du code quand les dépendances sont là, sinon dite", /`pnpm tsc --noEmit && pnpm lint`/.test(step) && /Without `node_modules`, say so/.test(step));
  check("... les fichiers par leur nom, jamais tout l'arbre", /git add -- <files>/.test(step) && !/git add -A|git add \./.test(step));
  check("... la preuve sans risque une fois en ligne : la taille de la réponse sans cookie, jamais son contenu affiché", step.includes('curl -s -o /dev/null -w "%{http_code} %{size_download}\\n" https://<site>/admin/<page>') && /\*\*Never print what comes back\*\*/.test(step) && /grep -c/.test(step));
  check("... et pour finir : un audit complet reste le rôle de /security", /a complete audit of each project remains the job of `\/security`/.test(step));
  check("... jamais un contrôle plus faible que celui du layout : layout dit (le contrôle du layout nommé, recopié), admin dit", /never a weaker one than its layout's/.test(step) && /`layout` is the check of the layout named in `layout` \(the same condition, the same redirect\), copied on the page's first lines/.test(step) && /`admin` is the project's own admin check/.test(step) && !/`session` is the session read/.test(step));
  check("... une page review peut être un espace admin hors de admin/(protected), ou un layout dont le contrôle se lit mal, compté comme une garde", /an admin space outside `admin\/\(protected\)`, or a layout whose check the script could not read for sure, which it counts as one/.test(step));
  check("... une page publique ne se ferme jamais : l'accueil, les tarifs restent tels quels, et dans le doute, demander", /Before closing a `review` page, make sure it is meant for signed-in people only: a public page \(the home page, the pricing, a page anyone may read\) stays as it is, and when in doubt, ask\./.test(step));
  check("... ce que --write ne posera pas (skipped) n'est jamais annoncé, sa raison est dite", /A `skipped` one is not written by `--write`: never announce it/.test(step) && /`helper\.status` is `would-write`/.test(step));
  check("... la barrière skipped dite là où l'étape traite existing : pas de page de connexion, ou un cookie de session qui n'est pas le sien (next-auth 4, cookie renommé)", /When `middleware\.status` is `skipped`, no barrier is written/.test(step) && /`next-auth-4`/.test(step) && /`custom-cookie`/.test(step) && /send the administrator back to sign-in forever/.test(step));
  check("... aucun fournisseur nommé : ni fichier d'hébergeur ou de forge, ni l'adresse prise dans le .env (le cliquet, décision 3)", !/vercel|github|deploy\.yml|NEXT_PUBLIC_APP_URL|check-deploy/i.test(step));
};
if (HARNESS === "hypervibe") {
  const u = read("skills/update-hypervibe-code/SKILL.md").replace(/\r\n/g, "\n");
  const step = reparation(u, "## Step 3f - Close the admin space of existing projects");
  const one = u.slice(u.indexOf("## Step 1 - Check"), u.indexOf("## Step 2 - Download"));
  check("/update-hypervibe : l'étape qui ferme l'espace admin des projets existants, après celle du lint (corrective 3.4.18, report R7e)", step !== "" && u.indexOf("## Step 3f - Close") > u.indexOf("## Step 3e - Repair the code check") && u.indexOf("## Step 3f - Close") < u.indexOf("## Step 4 - Wrap up"));
  check("... jouée aussi quand le plugin est déjà à jour (installé d'ailleurs, ou par l'ancien texte)", /If `updateAvailable` is false, run Step 3b \(the rules\), the hooks-chain step \(Step 3c - Close the hooks chain\), Step 3d, Step 3f and Step 3i first\./.test(one) && /Run Step 3b \(the rules\), the hooks-chain step \(Step 3c - Close the hooks chain\), Step 3d, Step 3f and Step 3i, then \*\*STOP\.\*\*/.test(one));
  etapeCommune(step, "/update-hypervibe");
  check("... le commit proposé", /\*\*The commit, offered\.\*\*/.test(step));
  check("... la mise en ligne reste un geste de la personne : proposée, et la question du garde-fou est son oui", /\*\*Putting it online, offered too\.\*\*/.test(step) && /the guardrail asks at that moment and lists what leaves, and that question is the person's yes/.test(step));
  check("... la réparation ne vaut qu'une fois déployée, et l'étape le dit", /\*\*The repair protects the live site only once it is deployed\*\*/.test(step) && /Say it plainly/.test(step));
  check("... l'adresse du site lue chez l'hébergeur (host.mjs address), jamais dans le .env, et l'attente de CE déploiement par le module (wait-deploy.mjs --sha)", /scripts\/host\/host\.mjs" address --project-dir "<app folder>"/.test(step) && /never taken from the local `\.env`/.test(step) && /scripts\/host\/wait-deploy\.mjs" --project-dir "<app folder>" --sha "\$\(git rev-parse HEAD\)"/.test(step) && /exit code 4/.test(step));
}
if (HARNESS === "hypervibe-enterprise-collab") {
  const u = read("skills/update-hypervibe-code-enterprise/SKILL.md").replace(/\r\n/g, "\n");
  const step = reparation(u, "## Close the admin space of existing projects");
  const un = u.slice(u.indexOf("## Step 1"), u.indexOf("## Bring the rules in step"));
  check("/update-hypervibe-code-enterprise (collaborateur) : l'étape qui ferme l'espace admin des projets existants, après celle du lint (corrective 2.4.17, report R7e)", step !== "" && u.indexOf("## Close the admin space") > u.indexOf("## Repair the code check of the current project") && u.indexOf("## Close the admin space") < u.indexOf("## Step 3 - Wrap up"));
  check("... jouée aussi quand le plugin est déjà à jour (Étape 1 et Étape 2 : une mise à jour automatique ne la joue pas)", (un.match(/close the admin space\s+of existing projects, then update the\s+projects' texts \(sections below\), then \*\*STOP\.\*\*/g) ?? []).length === 2);
  etapeCommune(step, "/update-hypervibe-code-enterprise");
  check("... un projet de l'organisation (lu par la façade de la forge) se met d'abord à jour avec l'équipe (_sync-branch), avant d'écrire", /scripts\/forge\/forge\.mjs" automations`[^\n]*answers `organisation: true`/.test(step) && /first goes through `_sync-branch`/.test(step) && step.indexOf("_sync-branch") < step.indexOf("--write"));
  check("... l'enregistrement proposé, sur la branche du collaborateur", /\*\*The commit on your branch, offered\.\*\*/.test(step) && /`collab\/<your-login>`/.test(step));
  check("... la mise en production reste un geste de la personne, par le chemin habituel de l'organisation (_publish-prod)", /\*\*Putting it in production, offered too\.\*\*/.test(step) && /saying "publish to production" is `_publish-prod`/.test(step) && /that question is the person's yes/.test(step));
  check("... la réparation ne vaut qu'une fois en production, et l'étape le dit (l'accord de l'administrateur compris)", /\*\*The repair protects the live site only once it is in production\*\*/.test(step) && /Say it plainly/.test(step) && /the site stays exposed until they approve/.test(step));
  check("... la preuve sur l'adresse que rend _publish-prod", /When `_publish-prod` hands back the live site's address \(`deployment\.address`\)/.test(step));
}
if (HARNESS === "hypervibe-enterprise-admin") {
  const u = read("skills/update-hypervibe-code-enterprise/SKILL.md");
  check("/update-hypervibe-code-enterprise (administrateur) : une phrase, ses collaborateurs se verront proposer la réparation à leur prochaine mise à jour (corrective 2.4.17, report R7e)", /\*"At their next update, your collaborators will be offered to close the admin space of the applications built before 2\.4\.16, and their fixes will reach production through the usual path\."\*/.test(u) && /This machine does not hold the applications' code/.test(u));
  check("... et ne lance aucune réparation (le script n'existe pas de ce côté)", !/repair-admin-gate/.test(u) && !has("scripts/repair-admin-gate.mjs"));
}

// La garde de la barrière (corrective 3.4.18, point 4 du report, R7e) : là où la barrière ne trouverait pas
// le cookie de session du projet (next-auth antérieur à la 5, cookie renommé), admin-gate.mjs la laisse de
// côté (`skipped`, avec sa raison), et les skills qui la lisent le disent.
{
  const dites = [
    ["_setup-auth-admin", /\*\*`adminGate\.status` is `skipped`\*\*: no middleware was written, and `adminGate\.reason` says why: `next-auth-4`[^\n]*`custom-cookie`[^\n]*send the administrator back to sign-in forever/],
    ["add-auth", /with `"status":"skipped"`, no middleware was written, and its `reason` \(`next-auth-4`, `custom-cookie`\) says why/],
    ["security", /With `"status":"skipped"`, no middleware is written, and its `reason` says why: `next-auth-4`[^\n]*`custom-cookie`[^\n]*send the administrator back to sign-in forever/],
  ].filter(([s]) => has(`skills/${s}/SKILL.md`) && has("scripts/admin-gate.mjs"));
  const muettes = dites.filter(([s, motif]) => !motif.test(read(`skills/${s}/SKILL.md`))).map(([s]) => s);
  if (dites.length) check(`la barrière laissée de côté (next-auth 4, cookie renommé) dite par les skills qui lisent admin-gate.mjs (corrective 3.4.18, report R7e)${muettes.length ? ` : muettes, ${muettes.join(", ")}` : ""}`, dites.length === 3 && muettes.length === 0);
}

// ── E2 (décision de l'auteur du 27/10/2026, en R7e) : Claude Code n'a plus besoin d'être relancé pour
// prendre en compte une nouvelle version du plugin. Aucune skill, aucune page DOC ni aucun README ne
// demande plus de le fermer et le rouvrir après une mise à jour (la consigne de relancer Claude
// Desktop pour un PATH, ou une première installation, n'est pas concernée).
{
  // Le verbe porte sur Claude Code lui-même (« reopen Claude Code in the extracted folder » de
  // /save-project, ou « relancez `/start` dans Claude Code », ne sont pas des relances après une mise à jour).
  const RELANCE = /(?:close and reopen|close and relaunch|restart|relaunch|reopen|reload)\s+Claude Code(?!\s+in\b)|relaunched Claude Code|Claude Code has been closed and relaunched|(?:rouvr|relanc|redémarr)\w*\s+Claude Code(?!\s+dans\b)|fermé puis relancé|ferme(?:z)? et (?:relance|rouvre)|a restart of Claude Code|Claude Code starts?:[^.\n]{0,60}restart it|démarrage de Claude Code\s*:[^.\n]{0,60}le relancer/i;
  const PREMIERE = /first installation|première installation/i;
  const fichiers = ["README.md", "README.fr.md"].filter(has);
  for (const s of readdirSync(join(ROOT, "skills"))) {
    for (const f of ["SKILL.md", "DOC.md", "DOC.fr.md"]) if (has(`skills/${s}/${f}`)) fichiers.push(`skills/${s}/${f}`);
  }
  const encore = [];
  for (const f of fichiers) {
    read(f).split("\n").forEach((l, i) => {
      if (RELANCE.test(l) && !PREMIERE.test(l)) encore.push(`${f}:${i + 1}`);
    });
  }
  check(`E2 : aucune skill, page DOC ni README ne demande de relancer Claude Code après une mise à jour${encore.length ? ` : encore ${encore.join(", ")}` : ""}`, fichiers.length > 10 && encore.length === 0);
  const maj = ["skills/update-hypervibe-code/SKILL.md", "skills/update-hypervibe-code-enterprise/SKILL.md"].filter(has).map(read).join("\n");
  check("E2 : la conclusion de la mise à jour garde la sauvegarde et sa suppression sur demande, sans relance", /once you have confirmed everything works, you can ask me to delete it/.test(maj) && !/close and reopen/i.test(maj));
}

// ── Les versions 3.4.19 à 3.4.21 et Enterprise 2.5.0, reportées en R7g. Un seul bloc pour les trois harnais,
// comme le reste de cette recette : chaque partie joue là où sa skill existe.
{
  const section = (texte, titre) => {
    const t = texte.replace(/\r\n/g, "\n");
    const at = t.indexOf(titre);
    return at < 0 ? "" : t.slice(at, (t.indexOf("\n## ", at + 3) + 1 || t.length + 1) - 1);
  };
  const MAJ = [["skills/update-hypervibe-code/SKILL.md", "/update-hypervibe-code"], ["skills/update-hypervibe-code-enterprise/SKILL.md", "/update-hypervibe-code-enterprise"]].filter(([f]) => has(f));
  for (const [f, nom] of MAJ) {
    const u = read(f).replace(/\r\n/g, "\n");
    const dir = f.replace("/SKILL.md", "");
    const docs = read(`${dir}/DOC.md`);
    const docsFr = read(`${dir}/DOC.fr.md`);
    const wrap = u.slice(u.search(/## Step (3|4) - Wrap up/));
    // La fin d'une mise à jour : la phrase publiée, prouvée au banc du 29/10/2026 pour la nouvelle conversation.
    check(`${nom} : la fin dit /reload-plugins, ou une nouvelle conversation`, /\*\*type `\/reload-plugins`\*\* \(or open a new conversation\)/.test(wrap));
    check("... et ses pages DOC aussi, dans les deux langues", /`\/reload-plugins`\*{0,2} \(or (?:to )?open a new conversation\)|`\/reload-plugins`\*\* \(or to open a new conversation\)/.test(docs) && /`\/reload-plugins`\*{0,2} \(ou (?:d’)?ouvr(?:ez|ir) une nouvelle conversation\)/.test(docsFr));
    // La sauvegarde n'est promise que là où elle est gardée (banc Desktop du 29/10/2026).
    check("... sa description ne promet plus de sauvegarde", !/swap with a backup|with a backup\./.test(/^description: .*$/m.exec(u)?.[0] ?? ""));
    check("... la sauvegarde n'est promise que si backupKept est vrai, et jamais sous Desktop", /`backupKept: true` → add/.test(wrap) && /`backupKept: false` → \*\*never promise a backup/.test(wrap));
    check("... sous Desktop, une phrase dit que l'écran Plugins garde l'ancien numéro", /`desktop: true` → add one sentence/.test(wrap) && /keep showing the old number in its Plugins screen/.test(wrap));
    check("... « which version is running? » : jamais en fouillant le disque", /## Which version is running\?/.test(u) && /never search the disk for a `plugin\.json`/.test(u) && /"which version is running\?"/.test(/^description: .*$/m.exec(u)?.[0] ?? ""));
    check("... l'étape des hooks décrit LOCAL : rien écrit, rien accordé, jamais un résultat inattendu", /`LOCAL` means this machine has no machine-wide git hooks/.test(u) && /\*\*nothing was written, nothing was trusted\*\*/.test(u) && /never as an unexpected result/.test(u));
    check("... « déjà à jour » remet aussi à niveau les règles et les hooks", (u.match(/also when Step 1 (?:or Step 2 )?finds? the plugin already up to date/g) ?? []).length >= 2);
    const doc = `${docs}\n${docsFr}`;
    check("... et les pages DOC le disent (Desktop, les hooks communs, rien d'accordé)", /Desktop deletes it on its own|Claude Desktop, which deletes it on its own|Desk?top.*deletes/.test(docs) && /machine-wide git hooks in step/.test(docs) && /hooks git communs/.test(docsFr) && /none is ever trusted to run its git hooks/.test(doc));
  }
  // La réparation étendue : le filtre de l'adresse de retour (3.4.19), les copies de travail (3.4.20).
  for (const [f, titre, nom] of [["skills/update-hypervibe-code/SKILL.md", "## Step 3f - Close the admin space of existing projects", "/update-hypervibe-code 3f"], ["skills/update-hypervibe-code-enterprise/SKILL.md", "## Close the admin space of existing projects", "/update-hypervibe-code-enterprise (collaborateur)"]]) {
    if (!has(f)) continue;
    const step = section(read(f), titre);
    if (!step) continue;
    check(`${nom} : l'ancien filtre réparé dans le même passage, --redirects sur les trois appels du script`, /--scan --cwd "\$\(pwd\)" --redirects/.test(step) && /--project-dir "<project folder>" --redirects --login-limit` \(writes nothing\)/.test(step) && /--project-dir "<project folder>" --write --redirects --login-limit`/.test(step));
    check("... annoncé avant d'écrire, compté dans la liste", /each file of `openRedirect` with `fix: "auto"`/.test(step) && /when `counts\.redirect` is above 0/.test(step) && /A trapped link can send someone/.test(step));
    check("... une ligne retouchée (fix: manual, kind: redirect) jamais réécrite, renvoyée à /security", /A line with `fix: "manual"`[^\n]*is never rewritten by this step, it is only said/.test(step) && /`kind: "redirect"`/.test(step));
    // Cas mixte relevé le 03/11/2026 (report de la 3.4.24) : formulaire réparé, route retouchée à la main.
    check("... le cas mixte (formulaire auto, route ou authorize() manual) dit que le message restera trompeur", /a form with `fix: "auto"` while its route or its `authorize\(\)` is `manual`/.test(step) && /instead of "too many attempts"/.test(step));
    check("... et la limite de connexion (report de la 3.4.23 / 2.5.1) : les entrées laissées à /security dites après les lignes de l'adresse", /then the lines left to `\/security` below \(`openRedirect`, then `loginLimit`\)/.test(step) && /`kind: "login-limit"`/.test(step));
    check("... uncommitted null n'est jamais « rien en attente », et aucun commit proposé avant que la personne ait regardé", /When `uncommitted` is `null`, git could not be asked/.test(step) && /it is never "nothing pending"/.test(step) && /When `uncommittedBefore` \(or `uncommitted` of point \d\) is `null`/.test(step));
    check("... un dépôt à plusieurs copies : UN projet, needed de la copie proposée, firstCopy dit pourquoi", /\*\*A project with `copies`\*\*/.test(step) && /it is ONE project, never one line per folder/.test(step) && /`firstCopy`/.test(step) && /(?:The project's `needed`, its counts and the repair are that copy's alone)/.test(step));
    check("... les autres copies : une ligne par projet, leur état en mots, jamais proposées à la réparation", /\*\*The other copies that still have the old pages\*\*/.test(step) && /`merged`, \*"with nothing pending, and already in <containedIn>"\*/.test(step) && /Never offer to repair them, to write in them, or to remove them/.test(step));
  }
  // Le solo : /update-hypervibe déjà à jour joue les règles et le chaînage (défaut D du banc Desktop).
  if (has("skills/update-hypervibe-code/SKILL.md")) {
    const u = read("skills/update-hypervibe-code/SKILL.md").replace(/\r\n/g, "\n");
    const un = u.slice(u.indexOf("## Step 1 - Check"), u.indexOf("## Step 2 - Download"));
    check("/update-hypervibe : à jour (marketplace et manuel), les règles et le chaînage, puis 3d, 3f et 3i", (un.match(/Run Step 3b \(the rules\), the hooks-chain step \(Step 3c - Close the hooks chain\), Step 3d, Step 3f and Step 3i/gi) ?? []).length === 2);
  }
  // Enterprise : la migration dite d'abord, et l'ordre des gestes sous Desktop.
  if (has("skills/update-hypervibe-code-enterprise/SKILL.md")) {
    const u = read("skills/update-hypervibe-code-enterprise/SKILL.md").replace(/\r\n/g, "\n");
    check("/update-hypervibe-code-enterprise : la migration dite d'abord, quelle que soit la suite (migration.message)", /\*\*First, whatever comes next\*\*: if it carries `migration` with a `message`/.test(u));
    check("... sous Desktop, l'ordre : désinstaller, téléverser, lancer la mise à jour", /uninstall the former plugins first, then upload the new ones, then run `\/update-hypervibe-code-enterprise` in a new conversation/.test(u));
    const docs = `${read("skills/update-hypervibe-code-enterprise/DOC.md")}\n${read("skills/update-hypervibe-code-enterprise/DOC.fr.md")}`;
    check("... et les pages DOC dans le même ordre, dans les deux langues", /first uninstall the old plugins \(Customize, Plugins tab\), then upload the new ones/.test(docs) && /d’abord désinstaller les anciens plugins \(Personnaliser, onglet Plugins\), puis téléverser les nouveaux/.test(docs));
    const readme = `${read("README.md")}\n${read("README.fr.md")}`;
    check("... et les README, sans aucun terminal", /first uninstall the old plugins \(Customize, Plugins tab\)/.test(readme) && /désinstaller d'abord les anciens plugins \(Personnaliser, onglet Plugins\)/.test(readme) && !/plugin marketplace add/.test(readme));
    check("il n'y a plus de passerelle d'ancienne commande dans ce harnais", !has("skills/update-hypervibe-team/SKILL.md"));
  }
  if (HARNESS === "hypervibe-enterprise-collab") {
    const u = read("skills/update-hypervibe-code-enterprise/SKILL.md");
    check("/update-hypervibe-code-enterprise (collaborateur) : --collab au scan, workBranches demande laquelle", /--redirects --login-limit --collab/.test(u) && /When `workBranches` is present/.test(u));
    check("... les textes des projets : proposés, jamais d'office", /## Update the projects' texts/.test(u) && /\*\*never unasked\*\*/.test(u) && /rename-project-texts\.mjs" --scan/.test(u));
    const start = startText(ROOT);
    check("/start : le plugin administrateur reconnu sous ses trois noms (Hypervibe Code Enterprise, 3.5.0), et nommé tel qu'il est", /const noms = \['hypervibe-code-enterprise-admin', 'hypervibe-enterprise-admin', 'hypervibe-team-admin'\]/.test(start) && /`\/<name>:start`/.test(start) && /claude plugin disable <name>/.test(start));
  }
  if (HARNESS === "hypervibe-enterprise-admin") {
    const u = read("skills/update-hypervibe-code-enterprise/SKILL.md");
    check("/update-hypervibe-code-enterprise (administrateur) : les sites encore liés dits avant le oui (linkedSites), le risque en mots simples", /\*\*Sites still linked to their repository\*\* \(`linkedSites`/.test(u) && /without going through the list of who may publish nor through the schema step/.test(u));
    const app = section(u, "## Bring the organisation's projects in step");
    check("... le retrait de l'application de l'hébergeur : par la façade, seulement quand aucun site n'est lié, à la main chez la forge", /host\.mjs" repository-links/.test(app) && /host\.mjs" repository-app/.test(app) && /no site there is in `bypass`, `git-only` or `unread`/.test(app) && /\*\*by hand, at the forge\*\*/.test(app));
    check("... les descriptions des dépôts : listées, le geste reste à la personne (le contrat de la forge n'a pas le verbe)", /repo-descriptions\.mjs"/.test(u) && /\*\*the harness writes nothing there\*\*/.test(u));
    const neuf = read("skills/new-project/SKILL.md");
    check("/new-project : un site existant encore lié est dit, détaché avec l'accord", /`status:"existing"` with a non-empty `linkedRepo`/.test(neuf) && /host\.mjs" disconnect --site "\$SITE_ID"/.test(neuf));
    const start = `${read("skills/start/SKILL.md")}\n${read("skills/start/DOC.md")}\n${read("skills/start/DOC.fr.md")}`;
    check("/start de l'administrateur : plus d'application de l'hébergeur à installer", !/repository-app/.test(start) && !/GitHub application|application GitHub/.test(start));
  }
  check("un harnais de cette version reste un harnais d'organisation pour la base sous ses trois noms (Hypervibe Code Enterprise, 3.5.0)", /\^hypervibe-\(\?:code-enterprise\|enterprise\|team\)-/.test(read("scripts/db/db.mjs")));
  if (has("skills/security/SKILL.md")) {
    const s = read("skills/security/SKILL.md");
    const n = s.slice(s.indexOf("### 1n"), s.indexOf("## Step 2 - Report"));
    check("/security 1n : un test sur le texte brut de l'adresse est un défaut, 🔴 comme s'il manquait ; le lecteur du harnais le trouve", /a test written on the raw text is a finding too, 🔴 like a missing one/.test(n) && /\*\*path of this site, read with the URL parser\*\*, never with a pattern on the raw text/.test(n) && /redirect-filter\.mjs" --project-dir/.test(n));
    check("... et le correctif est la fonction des gabarits", /function internalPath\(raw: string \| null \| undefined\): string \| null/.test(s) && !/\/\^\\\/\(\?!\[\/\\\\\]\)\//.test(s.slice(s.indexOf("### Shared counter") - 600, s.indexOf("### Shared counter"))));
  }
}

// ── R7d (passe avant le lot 9) : les défauts du texte relevés par la traduction ─────────────────────
{
  const skillFiles = readdirSync(join(ROOT, "skills")).flatMap((d) =>
    (existsSync(join(ROOT, "skills", d)) && statSync(join(ROOT, "skills", d)).isDirectory() ? readdirSync(join(ROOT, "skills", d)) : [])
      .filter((f) => /^SKILL.*\.md$/.test(f))
      .map((f) => [d, `skills/${d}/${f}`]),
  );
  // Le préalable du coffre se dit une fois, dans _ensure-vault. _get-secret et la mise en place du coffre le portent aussi.
  const PROPRIETAIRES = new Set(["_ensure-vault", "_get-secret", "add-keyring", "_add-keyring"]);
  const OLD_WORDS = /Empty output \/ error|\(vault never set up\)|if the vault does not exist|after two attempts/i;
  const WINDOW = /(launch\.mjs"?|\$LAUNCH"?) unlock/;
  const AGAIN = /closed again|locked again|closed meanwhile/;
  const fenetreAvantCompte = (text) => {
    const compte = text.search(/vault\.mjs"? account/);
    let at = 0;
    const fautes = [];
    for (const line of text.split("\n")) {
      if (WINDOW.test(line) && !AGAIN.test(line) && !(compte >= 0 && compte < at)) fautes.push(line.trim().slice(0, 80));
      at += line.length + 1;
    }
    return fautes;
  };
  const autrement = [];
  const fenetres = [];
  for (const [d, f] of skillFiles) {
    if (PROPRIETAIRES.has(d)) continue;
    const text = read(f);
    if (OLD_WORDS.test(text)) autrement.push(f);
    for (const l of fenetreAvantCompte(text)) fenetres.push(`${f}: ${l}`);
  }
  check("le préalable du coffre : aucune skill ne le redit autrement (sortie vide prise pour « jamais configuré », « if the vault does not exist », « two attempts ») (R7d)", autrement.length === 0 || console.log(autrement.join("\n")));
  check("... aucune skill n'ouvre la fenêtre sur un coffre fermé sans avoir lu `account` : elle suit `_ensure-vault` ; rouvrir un coffre refermé en route reste permis (R7d)", fenetres.length === 0 || console.log(fenetres.join("\n")));
  check("... témoins : la règle voit une fenêtre sans `account`, laisse passer un coffre refermé et une lecture de `account` d'abord", fenetreAvantCompte('run `launch.mjs unlock`').length === 1 && fenetreAvantCompte("the vault closed again: `launch.mjs unlock`").length === 0 && fenetreAvantCompte('node "$V/vault.mjs" account\nnode "$V/launch.mjs" unlock').length === 0);
  const SUIVENT = { hypervibe: ["add-cron", "add-db", "add-domain", "add-email", "add-storage", "quotas", "_migrate-workers", "_setup-gsc", "_setup-2fa-admin", "accessibility", "eco-audit", "seo", "seo-perf", "gsc", "rotate-secret", "_setup-ci-deploy", "update-hypervibe-code", "add-google-auth", "add-analytics"], "hypervibe-enterprise-admin": ["add-google-auth", "add-analytics", "add-github-auth", "add-backup-db", "quotas", "onboard-collab", "add-domain", "gsc", "_setup-gsc", "add-ai-to-project", "rotate-tokens", "add-email", "share-project", "delete-project", "dashboard", "new-email-address", "confirm-db-change", "manage-collabs", "demote-admin", "promote-admin", "register-cron", "manage-infra", "update-hypervibe-code-enterprise"], "hypervibe-enterprise-collab": ["accessibility", "eco-audit", "seo-perf", "add-cron", "install-project", "transfer-project"] }[HARNESS] ?? [];
  const sansRenvoi = SUIVENT.filter((d) => !read(`skills/${d}/SKILL.md`).includes("`_ensure-vault`"));
  check("... chacune de ces skills renvoie à `_ensure-vault` (R7d)", sansRenvoi.length === 0 || console.log(sansRenvoi.join(", ")));

  const lire = (d) => read(`skills/${d}/SKILL.md`);
  const blocsSansDossier = (text) => [...text.matchAll(/```bash\n([\s\S]*?)```/g)].filter((m) => /\$PLUGIN_DIR/.test(m[1]) && !/PLUGIN_DIR=/.test(m[1])).length;
  if (HARNESS === "hypervibe") {
    check("/start-hypervibe-code : plus de drapeau gitleaks à suivre, le script détecte le crochet (R7d)", !/STATUS_GITLEAKS/.test(lire("start-hypervibe-code")));
    check("/update-hypervibe-code : renvoie à _ensure-vault, et chaque bloc pose PLUGIN_DIR (R7d)", /`_ensure-vault`/.test(lire("update-hypervibe-code")) && blocsSansDossier(lire("update-hypervibe-code")) === 0);
    check("/gsc : le domaine de production se lit chez l'hébergeur, plus dans un `.env` (décision 3, R7d)", !/Read `\.env`, `\.env\.production`/.test(lire("gsc")));
  }
  if (HARNESS !== "hypervibe-enterprise-admin") {
    check("/add-storage : plus de section « To do » que rien n'écrit (R7d)", !/"To do"/.test(lire("add-storage")));
    const role = lire("add-role");
    check("/add-role : les utilisateurs se comptent, la table n'est pas relue, plus de `psql` (R7d)", /db\.select\(\{ n: count\(\) \}\)/.test(role) && !/db\.select\(\)\.from\(users\)/.test(role) && !/`psql`/.test(role));
    check("/add-dark-mode : plus de variable jamais posée (R7d)", !/\$globals_css/.test(lire("add-dark-mode")));
    check("/add-i18n : le menu promet ce que fait la ligne 2 (R7d)", !/next-intl config and the middleware/.test(lire("add-i18n")));
    check("/clean : plus de composants shadcn/ui proposés au retrait, contre 1g-bis (R7d)", !/components generated but never used/.test(lire("clean")));
    check("_spec : les mentions légales ne sont plus dites systématiques (R7d)", !/generates them systematically/.test(lire("_spec")));
  }
  if (HARNESS === "hypervibe-enterprise-admin") {
    check("les renvois de l'administrateur : plus de skill absente nommée comme appelante (_check-deps, _detect-project-root, _update-claude-md, descriptions) (R7d)", !/add-storage/.test(lire("_check-deps")) && !/Triggered by add-auth/.test(lire("_check-deps")) && /run `\/new-project` first/.test(lire("_detect-project-root")) && !/created by `\/bootstrap`/.test(lire("_update-claude-md")) && !/rotate-secret/.test(lire("_pull-env-vars")) && !/add-stripe/.test(lire("_push-env-vars")));
    const del = lire("delete-project");
    check("/delete-project 1.c : la sauvegarde absente de ce harnais est dite d'emblée (R7d)", /this plugin has no backup skill/.test(del) && !/if a `\/save-project` skill is available/.test(del));
    check("/delete-project : le retrait des accès au stockage en 5.g, une seule marque, le bloc des processus sous son point (R7d)", del.indexOf("storage.mjs\" remove-access") > del.indexOf("### 5.g") && del.indexOf("storage.mjs\" remove-access") < del.indexOf("### 5.h") && !/"not read"/.test(del) && del.indexOf('"$PROCESS" dashboard') < del.indexOf("5. **Sending key made by hand**"));
    const onb = lire("onboard-collab");
    check("/onboard-collab : l'étape de /start sous son vrai nom, et un projet existant sans espace ne renvoie plus vers /new-project (R7d)", /"The shared vault's base collections"/.test(onb) && /`\/new-project` would refuse it/.test(onb) && lire("start").includes("## Step 8 - The shared vault's base collections"));
    check("/new-project : un seul moment dit pour la création de l'espace du projet ; plus de « take over » (R7d)", !/created when the first collaborator is invited/.test(lire("new-project")) && !/explicitly chosen "take over"/.test(lire("new-project")));
    const st = lire("start");
    check("/start : plus de mise en ligne « avec cette même clé » contre 7.b, ni de drapeau gitleaks, ni d'étape 1 pour rouvrir le coffre (R7d)", !/with that same key/.test(st) && !/STATUS_GITLEAKS/.test(st) && /open the vault again \(Step 3bis\)/.test(st) && /offered in Step 4 after confirmation/.test(st));
    const gsc = lire("gsc");
    check("/gsc : pousse par la façade de la forge, comme /add-domain ; le domaine se lit chez l'hébergeur (R7d)", /forge\.mjs" push --repo "\$PROJECT" --dir "\$PROJECT_DIR"/.test(gsc) && !/make the commit \+ push from/.test(gsc) && !/read it in `\$WEB_DIR\/\.env`/.test(gsc));
    check("/prof : la porte des modèles est OpenRouter, comme /add-ai-to-project (R7d)", /\*\*OpenRouter\*\*/.test(lire("prof")) && !/\*\*Anthropic\*\*/.test(lire("prof")));
    check("/add-keyring : les secrets d'un projet ont leur espace au coffre (R7d)", !/stores \*\*only the global keys\*\*/.test(lire("add-keyring")));
    const bk = lire("add-backup-db");
    check("/add-backup-db : une erreur de lecture n'est plus « aucune base » en mode silencieux (R7d)", /`STATUS:error:db-unreadable`/.test(bk) && !/never "no database"\. \*\*In quiet mode\*\*, emit `STATUS:skipped:no-db`/.test(bk));
    check("/manage-infra : held-elsewhere ne saute plus les processus (R7d)", /move on to step 5 bis/.test(lire("manage-infra")));
    const up = lire("update-hypervibe-code-enterprise");
    check("/update-hypervibe-code-enterprise : la version annoncée est celle qui s'installe ; chaque bloc pose PLUGIN_DIR ; plus de $HARNESS (R7d)", /<applicableVersions\[harness\]>/.test(up) && !/<latestVersions\[harness\]>/.test(up) && blocsSansDossier(up) === 0 && !/\$HARNESS/.test(up));
    const conf = lire("confirm-db-change");
    check("/confirm-db-change : le travail en cours regardé avant de changer de branche, et le retour à la branche de départ (R7d)", conf.indexOf("git status --porcelain") > 0 && conf.indexOf("git status --porcelain") < conf.indexOf('git checkout "<MAIN>"') && /`git checkout -`/.test(conf));
    check("/new-email-address : venue de /add-domain sans code local, rien ne s'écrit dans le dossier courant (R7d)", /`PROJECT_DIR` empty/.test(lire("new-email-address")));
    check("/share-project : plus de chevron de trop ; /quotas : les décimales suivent la langue ; /manage-collabs : les mots du geste sont ceux du script (R7d)", !/<email>>/.test(lire("share-project")) && /follow the user's locale/.test(lire("quotas")) && !/ses futures demandes passeront par toi/.test(lire("manage-collabs")));
    check("/add-google-auth : `client_id` rangé en texte, comme /add-github-auth (R7d)", /--fields "client_id:text,client_secret:secret"/.test(lire("add-google-auth")) && /--vault "\$ITEM" client_id:text client_secret/.test(lire("add-google-auth")));
  }
  if (HARNESS === "hypervibe-enterprise-collab") {
    const SANDBOX = /only on your sandbox database\*\* \(`HYPERVIBE_DB_TARGET=sandbox`/;
    const oublie = ["security", "clean", "_setup-2fa-users", "_ensure-ai"].filter((d) => !SANDBOX.test(lire(d)));
    check("le préalable de la base d'essai : /security, /clean, _setup-2fa-users et _ensure-ai ne poussent que sur elle (R7d)", oublie.length === 0 || console.log(oublie.join(", ")));
    check("/clean : la poussée de 4b la vérifie avant, pas seulement en 4d (R7d)", /apply the cleaned schema via `pnpm db:push`, \*\*only on your sandbox/.test(lire("clean")));
    const boot = lire("bootstrap");
    check("/bootstrap : pas de skill absente à lancer (/add-analytics, /add-google-auth : celles de l'administrateur) ; `organisation: true`, plus `oui` (R7d)", !/^\d+\. `add-analytics`/m.test(boot) && !/user can add Google OAuth later/.test(boot) && /`organisation: true`, and your working branch/.test(boot));
    check("/add-map : la commande du script, plus une skill qui n'existe pas (R7d)", /_ensure-tools-path\.mjs/.test(lire("add-map")) && !/run `_ensure-tools-path` first/.test(lire("add-map")));
    check("/install-project et /pull-project-secrets : plus d'option « resume » ; un projet à reprendre va à /adopt-project (R7d)", !/choose "resume"/.test(lire("install-project")) && /"Change its infrastructure"/.test(lire("install-project")) && /with `\/adopt-project`/.test(lire("pull-project-secrets")));
    check("/rgpd-audit : le remède écrit sur place, plus un renvoi au CLAUDE.md global (R7d)", !/Règle prioritaire UTF-8/.test(lire("rgpd-audit")));
    check("/add-db : une nouvelle base se demande au /add-db de l'administrateur, pas à /new-project (R7d)", !/\(re\)create the project via `\/new-project`/.test(lire("add-db")));
    check("/start : plus de skill interne dans un message, et la licence (8 bis) n'est plus sautée (R7d)", !/_collect-secret/.test(lire("start")) && !/move on to Step 9/.test(lire("start")));
    check("où vont les clés : `.env` d'abord, comme /pull-project-secrets (/add-auth, /clean) ; /pull-project-secrets ne dit plus que seul l'admin pousse (R7d)", /already in `\.env` \(or `\.env\.local`/.test(lire("add-auth")) && /Local `\.env` \(and `\.env\.local`/.test(lire("clean")) && !/only the admin pushes secrets/.test(lire("pull-project-secrets")));
    check("la branche de production n'est plus écrite en dur (/seo-perf, eco-audit) ; /optimize ne promet plus une lecture impossible ; _ensure-ai porte la règle des modèles gratuits (R7d)", !/goes out from `main`/.test(lire("seo-perf")) && !/goes out from `main`/.test(lire("eco-audit")) && !/Cross-references the code with the real consumption/.test(lire("optimize")) && /No free model on personal data/.test(lire("_ensure-ai")));
    check("les retards sur le solo : /security 1g, _create-workflow, /save-project, /rotate-secret, /add-stripe, /seo (R7d)", /ERR_PNPM_AUDIT_BAD_RESPONSE/.test(lire("security")) && /## Step 1 - Read the brief/.test(lire("_create-workflow")) && !/came from `\/bootstrap`/.test(lire("_create-workflow")) && !/Dropbox\/Download by default/.test(lire("save-project")) && !/production\/preview\/development/.test(lire("rotate-secret")) && !/\/checkout, \/success/.test(lire("add-stripe")) && !/Aller au contenu/.test(lire("seo")));
    check("_sync-branch : un arrêt dit sa raison, pas seulement « aborted » ; _publish-prod la relaie (R7d)", /reason: "forge-unreadable"/.test(lire("_sync-branch")) && /reason: "account-unreadable"/.test(lire("_sync-branch")) && /with its `reason` in plain words/.test(lire("_publish-prod")));
    check("/add-cron : les lignes du CLAUDE.md dans un bloc, le rendu tient (R7d) ; /transfer-project : `<ITEM>` (R7d)", /project's clock:\n\s+```text/.test(lire("add-cron")) && /--name <ITEM> --service <Service>/.test(lire("transfer-project")));
  }
}

{
  // Step F3: a forge with no command line (`clis: []`). /start says it ready only on the facade's
  // answer, never "to install"; the pages DOC name a forge as an example, never GitHub as the only
  // one (decision of 08/10/2026), and the one that shows where a forge keeps the recette's
  // automation shows it for every forge shipped (read from each module, naming none here).
  // Read with its line breaks as spaces: the solo wraps its paragraphs.
  const start = startText(ROOT).replace(/\s+/g, " ");
  check("/start : une forge sans ligne de commande n'est jamais dite « à installer », et n'est prête que sur `signedIn: true` (F3)", /\*\*A forge with no command line\*\* answers `clis: \[\]`: nothing is installed for it, never say it is to install \(by hand or otherwise\)/.test(start) && /answers `"signedIn": true`, never before/.test(start) && (HARNESS === "hypervibe-enterprise-collab" ? /### 5\.b - A forge with no command line/.test(start) && /go to 5\.b now/.test(start) : /nothing to install is never "ready"/.test(start)));
  const docs = [];
  const walk = (dir) => {
    for (const n of readdirSync(join(ROOT, dir))) {
      const rel = `${dir}/${n}`;
      if (statSync(join(ROOT, rel)).isDirectory()) walk(rel);
      else if (/^DOC(\.fr)?\.md$/.test(n)) docs.push(rel);
    }
  };
  walk("skills");
  const sole = docs
    .flatMap((rel) => read(rel).split("\n").map((l, i) => [rel, i + 1, l]))
    .filter(([, , l]) => /GitHub/.test(l) && /forge|Actions|dépôt|repositor|code/i.test(l.replace(/Hypervibe Code/g, "")) && !/default|défaut|example|exemple|for instance|sign-in|sign in|connexion|login|oauth|identit/i.test(l))
    .map(([r, n]) => `${r}:${n}`);
  check(`les pages DOC nomment la forge à titre d'exemple, jamais GitHub comme la seule (décision du 08/10/2026, F3)${sole.length ? ` : ${sole.join(", ")}` : ""}`, docs.length > 0 && sole.length === 0);
  const forges = has("scripts/forge/providers") ? readdirSync(join(ROOT, "scripts/forge/providers")).filter((p) => has(`scripts/forge/providers/${p}/index.mjs`)) : [];
  const folders = [];
  for (const p of forges) folders.push((await import(pathToFileURL(join(ROOT, `scripts/forge/providers/${p}/index.mjs`)).href)).meta.ciLayout.workflows);
  const testDocs = docs.filter((r) => r.startsWith("skills/add-test/"));
  const unnamed = testDocs.flatMap((r) => folders.filter((f) => !read(r).includes(`\`${f}/tests.yml\``)).map((f) => `${r} : ${f}`));
  check(`/add-test (DOC) : où chaque forge livrée garde l'automatisme de la recette, chacune à sa place (F3)${unnamed.length ? ` : manquent ${unnamed.join(", ")}` : ""}`, folders.length > 0 && unnamed.length === 0);
}

// ── Construire par le cœur (bêta 3.5.0, décisions de l'auteur du 15/11/2026) ─────────────────────
// /bootstrap propose d'abord de décrire le cœur de l'app (un ou deux écrans, recommandé), le cahier
// des charges complet en second, et plus aucune option pour déposer un cahier existant. Avec le cœur,
// l'Étape 6 ne construit que lui, le CLAUDE.md du projet le garde, et le récapitulatif dit d'itérer.
// Le cahier complet n'est plus une commande : la skill interne _spec, que seul /bootstrap appelle.
if (has("skills/bootstrap/SKILL.md")) {
  const boot = read("skills/bootstrap/SKILL.md");
  const choix = /Suggestions: \["The core of my app, then we iterate \(recommended\)", "A full spec, built together step by step"\]/;
  const s4a = boot.slice(boot.indexOf("### 4a - Mode choice"), boot.indexOf("### 4b - Confirmation"));
  check("/bootstrap 4a : deux options, le cœur d'abord et recommandé, le cahier complet ensuite (15/11/2026)", choix.test(s4a) && (s4a.match(/^- Suggestions: /gm) ?? []).length === 1 && s4a.indexOf("**If the user chooses the core (recommended):**") > 0 && s4a.indexOf("**If the user chooses the core (recommended):**") < s4a.indexOf("**If the user chooses the full spec:**"));
  check("... plus d'option pour déposer un cahier existant, ni de renvoi à ses branches B et C", !/I already have a spec|provide an existing spec|branches B and C|option A or B|If the user chooses [ABC]\b/.test(boot));
  check("... le cœur demandé (un ou deux écrans), la raison dite en une ou deux phrases, les modules déduits du cœur seul", /Describe the heart of your app: the one thing it must do well, in one or two screens/.test(s4a) && /the best results come from building the core of the app first/.test(s4a) && /silently infer the addons from \*\*the core only\*\*/.test(s4a) && /Do not add a service the core does not need: it comes later, with the feature that needs it/.test(boot));
  check("... le cahier complet lance la skill interne _spec, qui y va droit", /Read and execute the internal `_spec` skill from this plugin: it is called only from here, and goes straight to the full guided spec/.test(s4a) && !/the `spec` skill/.test(boot));
  const s6 = boot.slice(boot.indexOf("## Step 6 - Building the application"), boot.indexOf("## Step 7 - "));
  check("/bootstrap 6 : avec le cœur, rien que le cœur, sans page ni fonction de plus, la structure du harnais gardée", /\*\*Build ONLY the core: its one or two screens and what they need to work\*\*/.test(s6) && /Stay inside the core\./.test(s6) && !/Be generous with features|Go beyond the minimum|All the pages the app logically needs/.test(s6) && /the legal pages and the favicon of Step 7, the 404 page/.test(s6));
  const s7a = boot.slice(boot.indexOf("### 7a - Complete `CLAUDE.md`"), boot.indexOf("### 7b - "));
  check("/bootstrap 7a : avec le cœur, le CLAUDE.md du projet le garde par _update-claude-md (le cœur, ses écrans, ce qui est laissé pour plus tard)", /\*\*If the core was chosen at Step 4\*\*, keep the core in the project's memory: invoke `_update-claude-md` with a custom section, heading `## The app's core`/.test(s7a) && /- Screens: /.test(s7a) && /- Left for later, deliberately: /.test(s7a) && /It changes nothing in the final summary/.test(s7a));
  const fin = boot.slice(boot.indexOf("### 8c - Mandatory final announcement"));
  check("/bootstrap 8c : avec le cœur, la suite dite (l'essayer, le corriger, puis une fonction à la fois), avant les tests", /\*\*If the core was chosen at Step 4, include:\*\*/.test(fin) && /Try the core first and tell me what to change until it is right\. Then add the features one at a time/.test(fin) && fin.indexOf("Next - Try the core, then grow it") < fin.indexOf("Next - Tests and cahier de recette"));
  const spec = has("skills/_spec/SKILL.md") ? read("skills/_spec/SKILL.md") : "";
  check("_spec : skill interne (user-invocable: false), sans page DOC, plus de commande /spec", /^name: _spec$/m.test(spec) && /^user-invocable: false$/m.test(spec) && !has("skills/spec") && !has("skills/_spec/DOC.md") && !has("skills/_spec/DOC.fr.md"));
  check("... toujours appelée par /bootstrap, droit au cahier complet : plus de choix ni de suite propres à une entrée seule", /This skill is called only by `\/bootstrap`'s full-spec option, where the user already chose the full spec over the core: go straight to the full guided spec below, with no second question/.test(spec) && !/Two ways in|Invoked on its own|After the spec|The core only/.test(spec));
  const noms = ["README.md", "README.fr.md", "skills/prof/SKILL.md", "skills/add-test/SKILL.md", "skills/bootstrap/SKILL.md"].filter(has);
  const encore = noms.filter((r) => /`\/spec`|\*\*\/spec\*\*/.test(read(r).replace(/^- \*\*A - (Build a spec together|Construire un cahier des charges ensemble)\*\* \(`\/spec`\).*$/gm, "")));
  check(`... et plus personne n'envoie vers /spec (README, /prof, /add-test, /bootstrap)${encore.length ? ` : encore ${encore.join(", ")}` : ""}`, encore.length === 0);
  if (has("skills/prof/SKILL.md")) {
    const prof = read("skills/prof/SKILL.md");
    check("/prof : les deux options de /bootstrap, le cœur recommandé d'abord, plus d'option B", /You have two options when you run `\/bootstrap`/.test(prof) && /\*\*The core of your app \(recommended\)\*\*/.test(prof) && !/\*\*Option B\*\*: You already have one/.test(prof));
  }
}

// ── Bêta 3.5.0 (16/11/2026) ─────────────────────────────────────
{
  const update = ["skills/update-hypervibe-code/SKILL.md", "skills/update-hypervibe-code-enterprise/SKILL.md"].filter(has).map(read).join("\n");
  if (update) {
    check("la mise à jour : une règle gardée qui nomme une ancienne copie du plugin est dite (stalePaths), jamais « formulation conservée » seule, et remise au texte du plugin sur un oui (--reset)", /\(`stalePaths`\)/.test(update) && /Never say "your wording is kept" alone for it/.test(update) && /update-global-claude-md\.mjs" --reset <id>/.test(update));
    check("... et les autorisations qui nomment une ancienne version du plugin, trouvées, jamais réécrites par le plugin (la personne les change par /permissions)", /scripts\/rules\/stale-permissions\.mjs"/.test(update) && /Never change them yourself, nor offer to/.test(update) && /`\/permissions`/.test(update) && !/stale-permissions\.mjs" --write/.test(update));
  }
  if (has("skills/security/SKILL.md")) {
    const sec = read("skills/security/SKILL.md");
    check("/security : une seule convention, celle déjà en place (requireAdmin() OU isAdmin() en tête de page), lue par le diagnostic de la réparation, jamais un second mécanisme", /\*\*One convention, the one already in place\.\*\*/.test(sec) && /scripts\/repair-admin-gate\.mjs\" --project-dir <project folder>` \(writes nothing\)/.test(sec) && /Never write `src\/server\/require-admin\.ts` in a project whose pages already check with `isAdmin\(\)`/.test(sec) && /so it runs only where `requireAdmin\(\)` is the convention/.test(sec));
  }
  if (has("skills/geo/SKILL.md")) {
    const geo = read("skills/geo/SKILL.md");
    check("/geo : le rapport dit que la lecture sous le nom d'un robot vient d'une adresse ordinaire, et ne confirme ni n'écarte un blocage par Cloudflare", /\*\*Say it in the report, every time this test ran\*\*: it sends the robot's name from an ordinary address/.test(geo) && /> - Note: reading the pages under a robot's name comes from an ordinary address/.test(geo));
  }
  if (has("skills/add-dark-mode/SKILL.md")) {
    const dm = read("skills/add-dark-mode/SKILL.md");
    check("/add-dark-mode : suppressHydrationWarning là où est vraiment le <html> (après /add-i18n, dans [locale]/layout.tsx), et une variante sombre déjà là gardée telle quelle", /After `\/add-i18n`, the root `app\/layout\.tsx` only returns its children/.test(dm) && !/NOT the one in `\[locale\]\/layout\.tsx` if i18n/.test(dm) && /`@custom-variant dark \(&:is\(\.dark \*\)\);`/.test(dm) && /keep it as it is and do NOT add a second one/.test(dm));
  }
}

console.log(`\n${checks - failures}/${checks} checks`);
process.exitCode = failures ? 1 : 0;
