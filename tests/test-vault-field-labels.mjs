#!/usr/bin/env node
// test-vault-field-labels.mjs - What a field is called in the vault's window (decided on 19/11/2026).
//
// The window asked for each value under the raw name of its field ("access_key_id (masque) :",
// "url :"). It now asks under a label a person reads, in their language, without accents (the
// Windows console mangles them), and still files the value under the field's own name. Held here:
//   - the label of a field: its caller's ("name:type:label"), else the table's, else its name made
//     readable; a project's variable keeps its own name;
//   - the table: the same fields in every language, nothing the console cannot show, and a label
//     for every field a module of this harness declares for its key;
//   - the window: both of its forms (a key for the vault, a secret for a project) ask under the
//     label and write under the name.
// The same file in the three harnesses (scripts/vault is shared). Reads files only.
//
//   node --import ./tests/_no-real-vault.mjs tests/test-vault-field-labels.mjs

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = join(ROOT, "scripts");
const { FIELD_LABELS, consoleText, fieldLabel, fieldSpecs, makeT, resolveLang } = await import(pathToFileURL(join(SCRIPTS, "vault", "i18n.mjs")).href);

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${!ok && detail ? ` (${String(detail).slice(0, 600)})` : ""}`);
}
const ascii = (s) => /^[\x20-\x7e]+$/.test(s);

console.log("── Le libellé d'un champ ──");
let specs = fieldSpecs("access_key_id:secret,secret_access_key:secret,application_id:text", "fr");
check("la clé d'un compte en trois champs : trois libellés français lisibles, les noms et les types gardés", specs.length === 3 && specs.map((s) => s.name).join(",") === "access_key_id,secret_access_key,application_id" && specs.map((s) => s.type).join(",") === "secret,secret,text" && specs[0].label === "Cle d'acces (Access Key ID)" && specs[1].label === "Cle secrete (Secret Key)" && specs[2].label === "Identifiant de l'application (Application ID)", JSON.stringify(specs));
check("... plus aucun nom brut dans ce que la fenêtre demande", specs.every((s) => s.label !== s.name && !/_/.test(s.label)));
specs = fieldSpecs("url:text,token:secret", "en");
check("une forge à son adresse, en anglais : l'adresse et la clé, chacune sous ses mots", specs[0].label === "Address (https://...)" && specs[1].label === "Access key (token)" && specs[1].type === "secret");
specs = fieldSpecs("access_key_id:secret,secret_access_key:secret,application_id:text?", "fr");
check("un champ facultatif (text?) reste un champ en clair, marque facultatif, et lui seul (banc reel du 22/11/2026)", specs[2].type === "text" && specs[2].optional === true && specs[0].optional === false && specs[1].optional === false, JSON.stringify(specs));
check("un type absent vaut secret, comme avant", fieldSpecs("api_key", "fr")[0].type === "secret" && fieldSpecs("api_key", "fr")[0].label === "Cle d'API (API key)");
specs = fieldSpecs("url:text:Adresse de votre instance Forgejo (https://…),token:secret:Clé créée à l’étape précédente : collez-la ici", "fr");
check("le libellé donné par l'appelant passe devant la table, sans accents ni caractère que la console abîme, deux-points compris", specs[0].label === "Adresse de votre instance Forgejo (https://?)" && specs[1].label === "Cle creee a l'etape precedente : collez-la ici" && specs.every((s) => ascii(s.label)), JSON.stringify(specs));
check("... dans une langue que la table ne porte pas, c'est lui qui est affiché", fieldSpecs("api_key:secret:Clave de API", "es")[0].label === "Clave de API" && fieldLabel(resolveLang("es"), "api_key") === "API key");
specs = fieldSpecs("STRIPE_SECRET_KEY:secret,DATABASE_URL:secret,URL:text", "fr");
check("la variable d'un projet garde son nom (c'est celui que la personne verra dans son projet), même quand il ressemble à un champ", specs.map((s) => s.label).join(",") === "STRIPE_SECRET_KEY,DATABASE_URL,URL");
check("... sauf quand l'appelant lui donne un libellé", fieldSpecs("HOST_TOKEN:secret:Cle de mise en ligne du site", "fr")[0].label === "Cle de mise en ligne du site" && fieldSpecs("HOST_TOKEN:secret:Cle de mise en ligne du site", "fr")[0].name === "HOST_TOKEN");
check("un champ inconnu : son nom rendu lisible, jamais vide", fieldLabel("fr", "billing_zone") === "billing zone" && fieldLabel("fr", "x") === "x");
check("consoleText : accents retirés, guillemets et apostrophes typographiques ramenés à l'ASCII", consoleText("Clé d’accès «privée»") === "Cle d'acces \"privee\"" && consoleText("  à côté  ") === "a cote");

console.log("\n── La table ──");
const langs = Object.keys(FIELD_LABELS);
check("la table porte le français et l'anglais, avec les mêmes champs", langs.includes("fr") && langs.includes("en") && langs.every((l) => Object.keys(FIELD_LABELS[l]).sort().join() === Object.keys(FIELD_LABELS.en).sort().join()));
const rough = langs.flatMap((l) => Object.entries(FIELD_LABELS[l]).filter(([, v]) => !ascii(v)).map(([k]) => `${l}.${k}`));
check("aucun libellé ne porte d'accent ni de caractère hors ASCII (la console de Windows les abîme)", rough.length === 0, rough.join(", "));
const same = Object.keys(FIELD_LABELS.fr).filter((k) => FIELD_LABELS.fr[k] === k || FIELD_LABELS.en[k] === k);
check("aucun libellé n'est le nom brut de son champ", same.length === 0, same.join(", "));

// Every field a module of this harness declares for its key has a label, in every language.
const declared = new Set();
for (const capability of existsSync(SCRIPTS) ? readdirSync(SCRIPTS) : []) {
  const providers = join(SCRIPTS, capability, "providers");
  if (!existsSync(providers)) continue;
  for (const provider of readdirSync(providers)) {
    const index = join(providers, provider, "index.mjs");
    if (!existsSync(index)) continue;
    const mod = await import(pathToFileURL(index).href);
    const presets = Array.isArray(mod.meta?.presets) ? mod.meta.presets : [null];
    for (const preset of presets) {
      if (preset && typeof mod.configure === "function") {
        try {
          mod.configure({ credential: null, options: { preset }, source: "recette" });
        } catch {
          continue;
        }
      }
      let needs = {};
      try {
        needs = typeof mod.requirements === "function" ? (await mod.requirements({})) ?? {} : {};
      } catch {
        needs = {};
      }
      for (const s of [mod.meta?.secret, ...(needs.secrets ?? [])]) {
        if (!s || typeof s !== "object") continue;
        if (typeof s.field === "string") declared.add(s.field);
        for (const [k, v] of Object.entries(s.fields ?? {})) declared.add(v === "text" || v === "secret" ? k : v);
        for (const k of ["accountField", "urlField", "sessionField"]) if (typeof s[k] === "string") declared.add(s[k]);
      }
    }
  }
}
const unlabelled = [...declared].filter((f) => typeof f === "string" && f && langs.some((l) => !FIELD_LABELS[l][f]));
check(`chaque champ qu'un module déclare pour sa clé a son libellé, dans chaque langue (${declared.size} champs lus dans les modules)`, declared.size >= 5 && unlabelled.length === 0, unlabelled.join(", "));

console.log("\n── La fenêtre ──");
const win = readFileSync(join(SCRIPTS, "vault", "interactive.mjs"), "utf8");
check("les deux formes de la fenêtre (une clé pour le coffre, un secret pour un projet) lisent leurs champs par fieldSpecs", (win.match(/fieldSpecs\((?:fieldsSpec|keysSpec), LANG\)/g) ?? []).length === 2 && !/\.trim\(\)\.split\(":"\)/.test(win));
check("... demandent chaque valeur sous son libellé, jamais sous le nom du champ", (win.match(/t\("hiddenPrompt", \{ name: s\.label \}\)/g) ?? []).length === 2 && (win.match(/t\((?:s\.optional \? "optionalPrompt" : )?"plainPrompt", \{ name: s\.label \}\)/g) ?? []).length === 2 && !/Prompt", \{ name: s\.name \}/.test(win));
check("... et rangent la valeur sous le nom du champ, inchangé", /fields\.push\(\{ name: s\.name, value: val, type: s\.type \}\)/.test(win) && /dotenvLine\(s\.name, val\)/.test(win));
const t = makeT("fr");
check("la ligne affichée commence par le libellé, sans accent", t("hiddenPrompt", { name: fieldLabel("fr", "access_key_id") }).startsWith("Cle d'acces (Access Key ID) (masque : ") && ascii(t("hiddenPrompt", { name: fieldLabel("fr", "access_key_id") })) && ascii(t("plainPrompt", { name: fieldLabel("fr", "url") })));

// Une saisie masquée ne montre pas ce qu'on colle : sans le dire, la personne attend sans savoir
// qu'il faut appuyer sur Entrée. Chaque invite masquée de la fenêtre (celles que promptMasked
// affiche) nomme la touche, dans chaque langue, et dit qu'une étoile s'affiche par caractère.
const ENTER = { en: /\bEnter\b/, fr: /\bEntree\b/ };
const masked = [...new Set([...win.matchAll(/promptMasked\(t\("(\w+)"/g)].map((m) => m[1]))];
check("la fenêtre a des invites masquées à vérifier (hiddenPrompt, passwordAgain)", masked.includes("hiddenPrompt") && masked.includes("passwordAgain"), masked.join(", "));
const noEnter = [];
for (const lang of Object.keys(ENTER)) for (const key of masked) if (!ENTER[lang].test(makeT(lang)(key, { name: "X" }))) noEnter.push(`${lang}.${key}`);
check("chaque invite masquée nomme la touche Entrée, dans chaque langue", noEnter.length === 0, noEnter.join(", "));
check("... et l'invite d'une valeur dit qu'une étoile s'affiche par caractère (c'est ce que fait promptMasked)", /star/.test(makeT("en")("hiddenPrompt", { name: "X" })) && /etoile/.test(makeT("fr")("hiddenPrompt", { name: "X" })) && /process\.stdout\.write\("\*"\)/.test(win));

console.log(`\n${checks - failures}/${checks} vérifications`);
if (failures) process.exit(1);
