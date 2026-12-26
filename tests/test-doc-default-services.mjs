#!/usr/bin/env node
// test-doc-default-services.mjs - The documentation pages of the skills (DOC.md, DOC.fr.md) name the
// default services as examples, never as the only ones possible (decision of 08/10/2026, lot 7,
// step 4e-3): "the forge that keeps your code (GitHub, by default)", never "everything goes through
// GitHub" or "a GitHub repo". The sign-in "with GitHub" of a site is an identity provider, not the
// forge: it is never caught here. Since lot 7, step 7d, the same holds for the harness's own pages:
// its README, the French one and SECURITY.md, where the forge was GitHub's Actions, accounts and
// organisations.
//
// Reads the pages of this harness, nothing else.
//
//   node tests/test-doc-default-services.mjs

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKILLS = join(ROOT, "skills");

/** What presents the default forge as the only one possible. */
const ONLY_ONE = [
  /tout passe par github/i,
  /everything goes through github/i,
  /\brepo github\b/i,
  /\bgithub repo\b/i,
  /\bdépôt github\b/i,
  /\bgithub repository\b/i,
  /github stocke le code/i,
  /github stores the code/i,
  /\bpseudo github\b/i,
  /\bgithub username\b/i,
  /\bl[’']horloge github\b/i,
  /\bthe github clock\b/i,
];

/** What the harness's own pages said of the forge, as if GitHub were the only one (lot 7, 7d): its
 *  automations, the account and the organisation there, what reaches it. Read with ONLY_ONE. */
const ROOT_ONLY_ONE = [
  /github actions/i,
  /\bgithub account\b/i,
  /\bcompte github\b/i,
  /\bgithub org(?:anization)?\b(?! by default)/i,
  /\borganisation github\b(?! par défaut)/i,
  /would reach github/i,
  /partirait sur github/i,
  /github tells/i,
  /github prévient/i,
  /\bgithub collaborators\b/i,
  /\bcollaborateurs github\b/i,
  /github private repo/i,
  /\brepo github privé/i,
  /\*\*github\*\* (?:for source control|pour le contrôle de version)/i,
];

let checks = 0;
let failures = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).slice(0, 600)})` : ""}`);
}

const found = [];
let pages = 0;
for (const name of readdirSync(SKILLS).sort()) {
  for (const doc of ["DOC.md", "DOC.fr.md"]) {
    const file = join(SKILLS, name, doc);
    if (!existsSync(file)) continue;
    pages += 1;
    readFileSync(file, "utf8").split("\n").forEach((line, i) => {
      const hit = ONLY_ONE.find((re) => re.test(line));
      if (hit) found.push(`${name}/${doc}:${i + 1} (${hit.source})`);
    });
  }
}
check("des pages de documentation sont lues", pages > 0, String(pages));
check("aucune page ne présente un service par défaut comme le seul possible (la forge : « GitHub, par défaut »)", found.length === 0, found.join(" | "));
// The rule reads what it should: a line it must catch, and the sign-in of a site, which it must not.
check(
  "... la règle attrape « tout passe par GitHub » et laisse la connexion « avec GitHub » d'un site",
  ONLY_ONE.some((re) => re.test("Tout passe par GitHub : ses automatismes déploient le site")) && !ONLY_ONE.some((re) => re.test("Ajouter la connexion avec Google ou GitHub (OAuth)")),
);

// The harness's own pages (lot 7, 7d).
const rootFound = [];
let rootPages = 0;
for (const page of ["README.md", "README.fr.md", "SECURITY.md"]) {
  const file = join(ROOT, page);
  if (!existsSync(file)) continue;
  rootPages += 1;
  readFileSync(file, "utf8").split("\n").forEach((line, i) => {
    const hit = [...ONLY_ONE, ...ROOT_ONLY_ONE].find((re) => re.test(line));
    if (hit) rootFound.push(`${page}:${i + 1} (${hit.source})`);
  });
}
check("le README et son pendant français sont lus", rootPages >= 2, String(rootPages));
check("le README, son pendant français et SECURITY.md ne présentent la forge par défaut que comme un exemple", rootFound.length === 0, rootFound.join(" | "));
check(
  "... la règle attrape les automatismes et le compte de GitHub pris pour ceux de la forge, et laisse la connexion « avec GitHub »",
  ROOT_ONLY_ONE.some((re) => re.test("your code gets pushed and GitHub Actions does the rest")) &&
    ROOT_ONLY_ONE.some((re) => re.test("sur le compte GitHub de l'organisation")) &&
    ![...ONLY_ONE, ...ROOT_ONLY_ONE].some((re) => re.test("| `/add-github-auth` | Add GitHub OAuth login (extends `/add-auth`) |")),
);


// Lot 8, step 7f: the same for every capability, its services' names read in the modules
// (meta.displayName): "goes through X", "passe par X", "X stores", "X stocke" present X as the only
// way, when X is one module among others (unless "by default" follows). A module's own setup sheet
// is not a documentation page: it is not read here.
{
  const names = new Set();
  for (const cap of readdirSync(join(ROOT, "scripts"))) {
    const dir = join(ROOT, "scripts", cap, "providers");
    if (!existsSync(dir)) continue;
    for (const p of readdirSync(dir)) {
      if (!existsSync(join(dir, p, "index.mjs"))) continue;
      const { meta } = await import(pathToFileURL(join(dir, p, "index.mjs")).href);
      if (meta?.displayName) names.add(meta.displayName);
    }
  }
  const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const only = [...names].flatMap((n) => [
    new RegExp(`\\b(?:goes|go|went) through ${esc(n)}\\b(?! \\(?by default)`, "i"),
    new RegExp(`\\bpasse(?:nt)? par ${esc(n)}\\b(?! \\(?par défaut)`, "i"),
    new RegExp(`\\b${esc(n)} (?:stores|stocke)\\b`, "i"),
  ]);
  const hits = [];
  const read = (file, label) =>
    readFileSync(file, "utf8").split("\n").forEach((line, i) => {
      const hit = only.find((re) => re.test(line));
      if (hit) hits.push(`${label}:${i + 1} (${hit.source})`);
    });
  for (const name of readdirSync(SKILLS).sort()) for (const doc of ["DOC.md", "DOC.fr.md"]) if (existsSync(join(SKILLS, name, doc))) read(join(SKILLS, name, doc), `${name}/${doc}`);
  for (const page of ["README.md", "README.fr.md", "SECURITY.md"]) if (existsSync(join(ROOT, page))) read(join(ROOT, page), page);
  check(`aucune page ne présente le service d'une capacité comme le seul possible (${names.size} noms lus dans les modules)`, names.size > 0 && hits.length === 0, hits.join(" | "));
  const one = [...names].sort()[0] ?? "X";
  check(`... la règle attrape « le stockage passe par ${one} » et laisse « par défaut ${one} »`, only.some((re) => re.test(`le stockage passe par ${one}, avec la clé du projet`)) && !only.some((re) => re.test(`un service de stockage (par défaut ${one})`)) && !only.some((re) => re.test(`goes through ${one} (by default)`)));
}

// Final review, zone 3 (3.12, 3.22): the pages of the site's skills name the default host and database
// as defaults, never as the only ones: "a <host> project", "a <database> API key must", "suspend
// <host>", the default region's city alone, or a site "connected to" its repository in an
// organisation (where the automations deploy it). The names read in the modules. The other pages go
// with 8.12 (decision 11), which may widen this list.
{
  const ZONE = ["bootstrap", "delete-project", "new-project"];
  const names = new Set();
  for (const cap of ["host", "db"]) {
    const dir = join(ROOT, "scripts", cap, "providers");
    if (!existsSync(dir)) continue;
    for (const p of readdirSync(dir)) {
      if (!existsSync(join(dir, p, "index.mjs"))) continue;
      const { meta } = await import(pathToFileURL(join(dir, p, "index.mjs")).href);
      if (meta?.displayName) names.add(meta.displayName.split(" ")[0]);
    }
  }
  const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const only = [
    ...[...names].flatMap((n) => [
      new RegExp(`\\b(?:a|an) (?:\\*\\*)?${esc(n)} project\\b`, "i"),
      new RegExp(`\\b(?:un|une) (?:\\*\\*)?projet ${esc(n)}\\b`, "i"),
      new RegExp(`\\b${esc(n)} API key must\\b`, "i"),
      new RegExp(`\\bclé (?:d['’])?API ${esc(n)} doit\\b`, "i"),
      new RegExp(`\\bsuspend(?:re)? ${esc(n)}\\b`, "i"),
    ]),
    /\((?:Frankfurt|Francfort)\)/,
    // "à" is not a word character for \b: its boundary is read by hand (a mutant that wrote
    // « à Francfort » went through).
    /(?:\bin|(?:^|[^\p{L}])à) (?:Frankfurt|Francfort)\b/iu,
    /(?<!not )connected to the code space|(?<!pas )relié à l[’']espace de code/i,
    // What /new-project no longer does (3.12): the address is written by the automation after the
    // first production deployment, and the automations the organisation customised are kept.
    /public address connected to the hosting|public address and the production database are set|adresse publique du site branchée|adresse publique du site et la base de production sont posées/i,
    /overwrite anything that had been customised|écraserait ceux qui auraient été personnalisés/i,
  ];
  const hits = [];
  let read = 0;
  for (const name of ZONE) {
    for (const doc of ["DOC.md", "DOC.fr.md"]) {
      const file = join(SKILLS, name, doc);
      if (!existsSync(file)) continue;
      read += 1;
      readFileSync(file, "utf8").split("\n").forEach((line, i) => {
        const hit = only.find((re) => re.test(line));
        if (hit) hits.push(`${name}/${doc}:${i + 1} (${hit.source})`);
      });
    }
  }
  check(`les pages des skills du site disent l'hébergeur et la base par défaut comme tels (revue finale 3.12, 3.22 ; ${names.size} noms lus dans les modules)`, read > 0 && names.size > 0 && hits.length === 0, hits.join(" | "));
  check("... la règle attrape « A **Vercel project** » et « suspend Vercel », et laisse « (Vercel, by default) »", names.has("Vercel") ? only.some((re) => re.test("- A **Vercel project** with automatic deployment")) && only.some((re) => re.test("(suspend Vercel, put the database to sleep)")) && !only.some((re) => re.test("- A **site at the host** (Vercel, by default) with automatic deployment")) : true);
  check("... et la ville seule, en anglais comme en français (« in Frankfurt », « à Francfort »), et laisse « en Europe » et la ville dite avec l'hébergeur par défaut", only.some((re) => re.test("the database in Frankfurt (GDPR-compliant)")) && only.some((re) => re.test("la base de données à Francfort (conforme au RGPD)")) && !only.some((re) => re.test("la base de données en Europe (conforme au RGPD)")) && !only.some((re) => re.test("- Le tout **hébergé en Europe** (Francfort, avec l'hébergeur par défaut)")));
}

console.log(`\n${checks - failures}/${checks} vérifications`);
if (failures) process.exit(1);
