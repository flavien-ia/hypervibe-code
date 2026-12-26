#!/usr/bin/env node
// test-managed-block.mjs - Recette of the managed rule blocks.
//
// A guardrail is only acquired once you have seen it do BOTH things: act when
// it must, and stay out of the way when it must not. For a block that rewrites
// a file the user also owns, "stay out of the way" is the half that matters:
// a sync that quietly overwrote an edited rule, or touched a byte outside its
// own markers, would be worse than the additive script it replaces.
//
//   node tests/test-managed-block.mjs

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { CATALOG } from "../scripts/rules/rules.mjs";
import { shortSha } from "../scripts/rules/managed-block.mjs";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts");
const GLOBAL_CLI = join(SCRIPTS, "update-global-claude-md.mjs");
const PROJECT_CLI = join(SCRIPTS, "rules", "update-project-claude-md.mjs");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

const rule = (id) => CATALOG.find((r) => r.id === id);
/** Le dernier texte livre AVANT le texte courant. Quand une regle n'a jamais
 *  ete reformulee (le cas de la plupart des regles d'un harnais qui vient
 *  d'adopter le moteur), c'est son texte courant : la recette doit alors
 *  verifier qu'il est reconnu tel quel, pas planter sur un tableau absent. */
const ancienTexte = (id) => {
  const r = rule(id);
  return r.previousTexts?.[0] ?? r.text;
};
const boxes = [];
function box() {
  const d = mkdtempSync(join(tmpdir(), "hv-rules-"));
  boxes.push(d);
  return d;
}

/** Writes a global CLAUDE.md made of: user text, a block built from `entries`,
 *  more user text. `entries` are [id, text, withSha] triples. */
function writeGlobal(home, entries, { crlf = false, withBlock = true } = {}) {
  const lines = [];
  lines.push("# Mon CLAUDE.md", "", "- Une note personnelle a moi.", "");
  if (withBlock) {
    lines.push("<!-- hypervibe:rules -->");
    lines.push("## Regles globales (Hypervibe)");
    lines.push("");
    for (const [id, text, withSha] of entries) {
      lines.push(withSha ? `<!-- rule:${id} sha:${shortSha(text)} -->` : `<!-- rule:${id} -->`);
      lines.push(`- ${text}`);
    }
    lines.push("<!-- /hypervibe:rules -->");
  }
  lines.push("", "## Ma section a moi", "", "- Encore du contenu.", "");
  const content = lines.join(crlf ? "\r\n" : "\n");
  const file = join(home, ".claude", "CLAUDE.md");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content, "utf8");
  return file;
}

function runGlobal(home, extra = []) {
  const out = execFileSync(process.execPath, [GLOBAL_CLI, "--home", home, ...extra], {
    encoding: "utf8",
  });
  return JSON.parse(out.trim().split("\n").pop());
}
function runProject(dir, extra = []) {
  const out = execFileSync(process.execPath, [PROJECT_CLI, "--dir", dir, ...extra], {
    encoding: "utf8",
  });
  return JSON.parse(out.trim().split("\n").pop());
}
const read = (f) => readFileSync(f, "utf8");

// ── a. No file at all ────────────────────────────────────────────────
{
  const home = box();
  const r = runGlobal(home);
  const file = join(home, ".claude", "CLAUDE.md");
  check("a. fichier absent -> cree", r.result === "created" && existsSync(file), r.result);
  check("a. les regles globales y sont", r.added.includes("vault-global-keys") && r.added.length >= 5, `${r.added.length} regles`);
  check("a. chaque marqueur porte une empreinte", !/<!-- rule:[\w-]+ -->/.test(read(file)));
}

// ── a2. The vault's line is its module's (lot 8, step 7d) ────────────
// The machine's vault module names itself in the global block, at the place the line always had
// (the first); the machine's vault is read from its own home (--home here, where its stack manifest
// lives), and when it uses another vault, the line left untouched from the first one is rewritten,
// never doubled.
{
  const home = box();
  const first = runGlobal(home);
  const file = join(home, ".claude", "CLAUDE.md");
  const before = read(file);
  const firstMarker = /rule:([\w-]+)/.exec(before)?.[1];
  mkdirSync(join(home, ".hypervibe"), { recursive: true });
  writeFileSync(join(home, ".hypervibe", "stack.json"), JSON.stringify({ vault: "onepassword" }));
  const r = runGlobal(home);
  const after = read(file);
  check(
    "a2. la ligne du coffre vient du module du coffre de la machine, en tête du bloc, et la copie intacte de l'autre coffre est réécrite",
    first.added.includes("vault-global-keys") && firstMarker === "vault-global-keys" && before.includes("Coffre-fort (Bitwarden)") && r.updated.includes("vault-global-keys") && after.includes("Coffre-fort (1Password)") && !after.includes("Coffre-fort (Bitwarden)") && after.split("rule:vault-global-keys").length === 2,
    `${firstMarker} ${JSON.stringify(r)}`,
  );
  // A block written before the fingerprints (a marker without sha): the other vault's line is known
  // by the fingerprint its module declares, and rewritten all the same.
  const { rules: bitwardenLine } = await import("../scripts/vault/providers/bitwarden/index.mjs");
  const old = box();
  const oldFile = writeGlobal(old, [["vault-global-keys", bitwardenLine().find((x) => x.id === "vault-global-keys").text, false]]);
  mkdirSync(join(old, ".hypervibe"), { recursive: true });
  writeFileSync(join(old, ".hypervibe", "stack.json"), JSON.stringify({ vault: "onepassword" }));
  const r2 = runGlobal(old);
  check("a2. ... et dans un bloc écrit avant les empreintes, la ligne de l'autre coffre est reconnue à l'empreinte que déclare le module", r2.updated.includes("vault-global-keys") && read(oldFile).includes("Coffre-fort (1Password)") && !read(oldFile).includes("Coffre-fort (Bitwarden)"), JSON.stringify(r2));
}

// ── a3. A copy of the vault's line left in a project block by an earlier version is moved out (7d) ─
// The line is the vault module's now: the project updater still knows it, as a line of the global
// block, so an untouched copy found in a project block goes, as it did when the catalogue held it.
{
  const { rules: vaultLine } = await import("../scripts/vault/providers/bitwarden/index.mjs");
  const line = vaultLine().find((r) => r.id === "vault-global-keys");
  const dir = box();
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", dependencies: { next: "15.0.0" } }), "utf8");
  const claude = join(dir, "CLAUDE.md");
  writeFileSync(
    claude,
    ["# demo", "", "## Conventions", "", "<!-- hypervibe:project-rules -->", "### Règles Hypervibe (projet)", "", `<!-- rule:vault-global-keys sha:${shortSha(line.text)} -->`, `- ${line.text}`, "<!-- /hypervibe:project-rules -->", ""].join("\n"),
    "utf8",
  );
  const r = runProject(dir);
  check("a3. une copie intacte de la ligne du coffre laissée dans un bloc de projet en sort", Boolean(line) && !read(claude).includes("rule:vault-global-keys") && (r.retired ?? []).includes("vault-global-keys"), JSON.stringify(r));
}

// ── b. Current shipped format (markers, no fingerprint), untouched ───
{
  const home = box();
  const ids = ["no-build-for-verify", "no-push-without-consent", "todo-list-complex-tasks"];
  const file = writeGlobal(home, ids.map((id) => [id, rule(id).text, false]));
  const r = runGlobal(home);
  const after = read(file);
  check("b. adopte sans rien reecrire", r.updated.length === 0 && r.keptEdited.length === 0, `updated=${r.updated}`);
  check("b. empreintes posees", ids.every((id) => new RegExp(`<!-- rule:${id} sha:[0-9a-f]{12} -->`).test(after)));
  check("b. textes intacts", ids.every((id) => after.includes(rule(id).text)));
}

// ── c. An older shipped wording is recognised and updated ────────────
{
  const home = box();
  const r0 = rule("no-build-for-verify");
  const ancien = ancienTexte("no-build-for-verify");
  const file = writeGlobal(home, [["no-build-for-verify", ancien, false]]);
  const r = runGlobal(home);
  const after = read(file);
  if (ancien === r0.text) {
    // Jamais reformulee dans ce harnais : le seul engagement verifiable est
    // qu'elle soit reconnue et laissee telle quelle.
    check("c. formulation courante -> reconnue, pas touchee", r.keptEdited.length === 0 && after.includes(r0.text));
  } else {
    check("c. ancienne formulation -> mise a jour", r.updated.includes("no-build-for-verify"), `updated=${r.updated}`);
    check("c. texte courant en place", after.includes(r0.text) && !after.includes(ancien));
  }
}

// ── d. A rule the user edited is theirs ──────────────────────────────
{
  const home = box();
  const mien = "Ne jamais lancer `pnpm build`, sauf le vendredi (ma version a moi).";
  const file = writeGlobal(home, [["no-build-for-verify", mien, false]]);
  const r = runGlobal(home);
  const after = read(file);
  check("d. regle editee -> conservee", r.keptEdited.includes("no-build-for-verify"), `keptEdited=${r.keptEdited}`);
  check("d. conservee a l'octet pres", after.includes(`- ${mien}`));
  check("d. pas de doublon", after.split("no-build-for-verify").length - 1 === 1);
}

// ── d.bis Same, with a fingerprint that no longer matches ────────────
{
  const home = box();
  const r0 = rule("no-push-without-consent");
  const file = join(home, ".claude", "CLAUDE.md");
  mkdirSync(dirname(file), { recursive: true });
  // Fingerprint of the delivered text, but the text has since been edited.
  writeFileSync(
    file,
    [
      "<!-- hypervibe:rules -->",
      "## Regles globales (Hypervibe)",
      "",
      `<!-- rule:no-push-without-consent sha:${shortSha(r0.text)} -->`,
      "- Ma version personnelle de la regle de push.",
      "<!-- /hypervibe:rules -->",
      "",
    ].join("\n"),
    "utf8",
  );
  const r = runGlobal(home);
  check("d.bis empreinte qui ne correspond plus -> conservee", r.keptEdited.includes("no-push-without-consent"));
  check("d.bis texte personnel intact", read(file).includes("- Ma version personnelle de la regle de push."));
}

// ── e. A retired rule goes, unless it was edited ─────────────────────
{
  const home = box();
  const retiree = rule("deps-audit-before-prod");
  const file = writeGlobal(home, [["deps-audit-before-prod", ancienTexte("deps-audit-before-prod"), false]]);
  const r = runGlobal(home);
  check("e. regle retiree (ancien texte casse) -> supprimee", r.retired.includes("deps-audit-before-prod"), `retired=${r.retired}`);
  check("e. absente du fichier", !read(file).includes("deps-audit-before-prod"));

  const home2 = box();
  const file2 = writeGlobal(home2, [["deps-audit-before-prod", "Mon audit a moi, que je garde.", false]]);
  const r2 = runGlobal(home2);
  check("e. regle retiree mais editee -> conservee", r2.keptEdited.includes("deps-audit-before-prod"));
  check("e. texte personnel intact", read(file2).includes("- Mon audit a moi, que je garde."));
}

// ── f. A project rule sitting in the global block goes home ──────────
{
  const home = box();
  const file = writeGlobal(home, [["cursor-pointer-hover", rule("cursor-pointer-hover").text, false]]);
  const r = runGlobal(home);
  check("f. regle de scope projet -> retiree du global", r.retired.includes("cursor-pointer-hover"));
  check("f. absente du bloc global", !read(file).includes("cursor-pointer-hover"));
}

// ── g. An id we know nothing about is left alone ─────────────────────
{
  const home = box();
  const file = writeGlobal(home, [["ma-regle-perso", "Toujours commencer par un cafe.", false]]);
  const r = runGlobal(home);
  const after = read(file);
  check("g. id inconnu -> signale", r.unknown.includes("ma-regle-perso"), `unknown=${r.unknown}`);
  check("g. id inconnu -> intact", after.includes("- Toujours commencer par un cafe."));
}

// ── h. Idempotence ───────────────────────────────────────────────────
{
  const home = box();
  runGlobal(home);
  const file = join(home, ".claude", "CLAUDE.md");
  const avant = read(file);
  const r2 = runGlobal(home);
  check("h. second passage -> no-change", r2.result === "no-change", r2.result);
  check("h. octet pour octet identique", read(file) === avant);
}

// ── i. Nothing outside the block moves, CRLF included ────────────────
{
  const home = box();
  const file = writeGlobal(home, [["no-build-for-verify", ancienTexte("no-build-for-verify"), false]], { crlf: true });
  const avant = readFileSync(file);
  const coupe = (buf) => {
    const s = buf.toString("utf8");
    const i = s.indexOf("<!-- hypervibe:rules -->");
    const j = s.indexOf("<!-- /hypervibe:rules -->") + "<!-- /hypervibe:rules -->".length;
    return [s.slice(0, i), s.slice(j)];
  };
  const [avantDebut, avantFin] = coupe(avant);
  runGlobal(home);
  const apres = readFileSync(file);
  const [apresDebut, apresFin] = coupe(apres);
  check("i. contenu avant le bloc identique", avantDebut === apresDebut);
  check("i. contenu apres le bloc identique", avantFin === apresFin);
  check("i. CRLF preserve dans le bloc", !/[^\r]\n/.test(apres.toString("utf8")));
}

// ── j. Dry run writes nothing ────────────────────────────────────────
{
  const home = box();
  const file = writeGlobal(home, [["no-build-for-verify", "Texte a mettre a jour.", false]]);
  const avant = readFileSync(file);
  const r = runGlobal(home, ["--dry-run"]);
  check("j. dry-run rapporte", r.result !== "no-change", r.result);
  check("j. dry-run n'ecrit rien", Buffer.compare(avant, readFileSync(file)) === 0);
}

// ── k/l/m. The project block ─────────────────────────────────────────
{
  const dir = box();
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", dependencies: { next: "15.0.0", "drizzle-orm": "0.44.0" } }), "utf8");
  const claude = join(dir, "CLAUDE.md");
  writeFileSync(
    claude,
    ["# demo", "", "## Stack", "", "- **Database**: Neon PostgreSQL", "", "## Conventions", "", "- DB: import from `@demo/db`.", "", "## Environment Variables", "", "- `DATABASE_URL`", ""].join("\n"),
    "utf8",
  );
  const r = runProject(dir);
  const after = read(claude);
  check("k. bloc projet cree", r.result === "created" && after.includes("<!-- hypervibe:project-rules -->"), r.result);
  check("k. pose sous ## Conventions", after.indexOf("## Conventions") < after.indexOf("<!-- hypervibe:project-rules -->"));
  check("k. avant ## Environment Variables", after.indexOf("<!-- /hypervibe:project-rules -->") < after.indexOf("## Environment Variables"));
  check("k. regles de la base presentes (drizzle detecte) : la neutre du harnais, celle du module", after.includes("rule:db-management") && after.includes("rule:db-egress-reads"));
  check("k. la regle retiree n'est jamais posee", !after.includes("rule:neon-rest-vault"));
  check("k. regles globales absentes du projet", !after.includes("vault-global-keys"));
  check("m. lignes des skills add-* intactes", after.includes("- DB: import from `@demo/db`.") && after.includes("- **Database**: Neon PostgreSQL"));
  const r2 = runProject(dir);
  check("l. second passage -> no-change", r2.result === "no-change", r2.result);
}

// ── n. A project without a database does not get the database rule ───
{
  const dir = box();
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "vitrine", dependencies: { next: "15.0.0" } }), "utf8");
  const r = runProject(dir);
  check("n. pas de base -> pas de regle de gestion de la base", !r.added.includes("db-management"), `added=${r.added.length}`);
}

// ── Une ancienne formulation se reconnait a son EMPREINTE ─────────────
// Les regles de la base sont une donnee du module de base. Ses anciennes formulations n'y sont
// plus recopiees : seule leur empreinte est gardee (previousShas, textShas). Une copie intacte
// d'avant les empreintes (sans `sha:` dans son marqueur) doit rester reconnue, une copie
// retouchee par la personne doit rester la sienne.
if (existsSync(PROJECT_CLI)) {
  const ANCIENNE_GESTION = "Neon : provisioning + gestion via l'API REST `https://console.neon.tech/api/v2/...` avec la clé `NEON.api_key` rangée dans le coffre-fort (Bitwarden). Exécution de SQL via le helper `scripts/neon/run-sql.mjs` du plugin (SQL-over-HTTP, pas besoin de psql) : `node run-sql.mjs \"SELECT ...\"` (lit `DATABASE_URL` du `.env` du projet) ou `--conn <url>`. Le SQL destructeur (DROP, TRUNCATE, DELETE/UPDATE sans WHERE) est refusé sans le drapeau `--destructif`.";
  const ANCIENNES_LECTURES = "Lectures en base : l'egress est le quota qui saute en premier sur le plan gratuit Neon, et le seul mutualisé sur TOUT le compte (5 Go/mois, tous projets confondus). Il ne dépend pas de la taille de la base mais du nombre de lectures multiplié par ce que chacune renvoie : une base de 40 Mo lue 100 fois envoie 4 Go, donc un projet minuscule peut crever le quota de tous les autres. Dans tout code qui lit en base : (1) ne sélectionner que les colonnes réellement affichées (jamais de `.select()` nu, jamais de `findMany()` sans `columns`) et toujours borner une liste par un `limit` - une colonne large non affichée (texte long, JSON, logs) reste hors de la requête ; (2) préférer un événement ou un rafraîchissement déclenché par l'utilisateur au polling, et si le polling est inévitable, l'arrêter dès qu'il n'y a plus rien en cours (`refetchInterval` en fonction qui renvoie `false`) et ne jamais descendre sous 30 s au repos ; (3) sur une page ou une route adossée à la base, `revalidate` >= 600 et jamais de `force-dynamic` - la base se suspend après 5 min sans requête, tout ce qui la sollicite plus souvent la garde éveillée 24/7 et brûle les 100 h de calcul mensuelles ; la fraîcheur immédiate se fait par `revalidatePath()`/`revalidateTag()` dans la mutation qui publie, pas en raccourcissant l'intervalle ; (4) ne jamais stocker ni servir de binaire (images, PDF, gros JSON) depuis la base, ça va sur le stockage objet. Avant de proposer une fonctionnalité temps réel (collaboration, live update, présence), le signaler explicitement avec un ordre de grandeur du volume sortant.";
  const bloc = (entries) => ["# demo", "", "## Conventions", "", "<!-- hypervibe:project-rules -->", "### Regles Hypervibe (projet)", "", ...entries.flatMap(([id, text]) => [`<!-- rule:${id} -->`, `- ${text}`]), "<!-- /hypervibe:project-rules -->", ""].join("\n");
  {
    const dir = box();
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", dependencies: { next: "15.0.0", "drizzle-orm": "0.44.0" } }), "utf8");
    writeFileSync(join(dir, "CLAUDE.md"), bloc([["neon-rest-vault", ANCIENNE_GESTION], ["db-egress-reads", ANCIENNES_LECTURES]]), "utf8");
    const r = runProject(dir);
    const after = read(join(dir, "CLAUDE.md"));
    check("r. l'ancienne regle de gestion, intacte et sans empreinte, est retiree", r.retired.includes("neon-rest-vault") && !after.includes("rule:neon-rest-vault"), JSON.stringify(r.retired));
    check("r. la regle neutre du harnais la remplace", r.added.includes("db-management") && (after.includes("scripts/db/db.mjs") || after.includes("scripts/db/run-sql.mjs")));
    check("r. l'ancienne formulation des lectures en base est mise a jour, pas doublee", r.updated.includes("db-egress-reads") && !r.keptEdited.includes("db-egress-reads") && (after.match(/rule:db-egress-reads/g) ?? []).length === 1);
  }
  {
    const dir = box();
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", dependencies: { next: "15.0.0", "drizzle-orm": "0.44.0" } }), "utf8");
    writeFileSync(join(dir, "CLAUDE.md"), bloc([["neon-rest-vault", `${ANCIENNE_GESTION} Et ma precision a moi.`]]), "utf8");
    const r = runProject(dir);
    check("s. retouchee par la personne, elle reste la sienne, mot pour mot", r.keptEdited.includes("neon-rest-vault") && read(join(dir, "CLAUDE.md")).includes("Et ma precision a moi."), JSON.stringify(r.keptEdited));
  }
}

// ── Une regle qui quitte le global : morte, ou descendue dans le projet ? ──
// Les deux sortent du bloc global, et les confondre coute cher : une regle
// morte ne demande rien a l'utilisateur, une regle descendue en projet ne
// s'applique PLUS NULLE PART tant qu'il n'a pas ecrit le bloc projet dans ses
// depots existants. Signale le 21/08/2026 par un utilisateur qui a vu sept
// regles disparaitre de son global sans savoir qu'il devait aller les
// chercher ailleurs.
{
  const projet = CATALOG.find((r) => r.scope === "project" && !r.retired);
  const morte = CATALOG.find((r) => r.retired);
  const globale = CATALOG.find((r) => r.scope === "global" && !r.retired && !r.enabledBy);
  if (!projet || !morte || !globale) {
    check("o. catalogue exploitable pour le test de scission", false, "un des trois cas manque");
  } else {
    const home = box();
    writeGlobal(home, [
      [globale.id, globale.text, true],
      [projet.id, projet.text, true],
      [morte.id, morte.text, true],
    ]);
    const r = runGlobal(home);
    check(
      "o. la regle descendue en projet est signalee comme telle",
      r.movedToProject?.includes(projet.id) && !r.droppedForGood?.includes(projet.id),
      `movedToProject=${(r.movedToProject ?? []).join(",")}`,
    );
    check(
      "p. la regle morte est signalee comme abandonnee",
      r.droppedForGood?.includes(morte.id) && !r.movedToProject?.includes(morte.id),
      `droppedForGood=${(r.droppedForGood ?? []).join(",")}`,
    );
    check(
      "q. retired reste la liste complete (appelants d'avant la scission)",
      r.retired.length === (r.movedToProject ?? []).length + (r.droppedForGood ?? []).length,
      `retired=${r.retired.length}`,
    );
    check(
      "r. la regle globale active n'est pas emportee",
      !r.retired.includes(globale.id),
      r.retired.join(","),
    );
  }
}

// R7 (revue finale 7.4): the heading remember-global-key.mjs writes in the global CLAUDE.md speaks the
// harness's language (the solo, an English harness, wrote a French one), and a heading of the other
// language already in the file is kept: never a second section.
{
  const KEY_CLI = join(SCRIPTS, "remember-global-key.mjs");
  const harness = JSON.parse(readFileSync(join(SCRIPTS, "..", ".claude-plugin", "plugin.json"), "utf8")).name.replace(/^hypervibe-code$/, "hypervibe");
  const remember = (home) =>
    execFileSync(process.execPath, [KEY_CLI, "--name", "CLE_DE_RECETTE", "--line", "CLE_DE_RECETTE (api_key): a key of the recette."], {
      encoding: "utf8",
      env: { ...process.env, HOME: home, USERPROFILE: home },
    });
  const english = "## API keys recorded by the skills";
  const french = "## Clés API enregistrées par les skills";
  const own = harness === "hypervibe" ? english : french;
  const other = harness === "hypervibe" ? french : english;
  const fresh = box();
  remember(fresh);
  const written = existsSync(join(fresh, ".claude", "CLAUDE.md")) ? readFileSync(join(fresh, ".claude", "CLAUDE.md"), "utf8") : "";
  check("remember-global-key.mjs: its heading in the harness's language (revue finale 7.4)", written.includes(`${own}\n`) && written.includes("- CLE_DE_RECETTE (api_key)"), written.slice(0, 200));
  const before = box();
  mkdirSync(join(before, ".claude"), { recursive: true });
  writeFileSync(join(before, ".claude", "CLAUDE.md"), `# Mon CLAUDE.md\n\n${other}\n\n- AUTRE (api_key): written before.\n`);
  remember(before);
  const kept = readFileSync(join(before, ".claude", "CLAUDE.md"), "utf8");
  check("... and a heading of the other language already there is kept, never a second section", kept.includes(`${other}\n- CLE_DE_RECETTE (api_key)`) && !kept.includes(own), kept.slice(0, 300));
}

// ── v. A versioned plugin folder is not an edit (16/11/2026) ──────
// An earlier session had written the real folder of version 3.0.1 in place of the placeholder of a
// rule: the engine took it for an edit of the person, and every update kept a rule that ran an old
// copy of the plugin. A text that differs from a known one by the plugin's folder only is the
// plugin's; one the person reworded and that still names such a folder is kept, said
// (`stalePaths`), and put back on their yes only (`--reset`).
{
  const OLD = ["C:", "Users", "alex", ".claude/plugins/cache/hypervibe-harness/hypervibe/3.0.1"].join("/");
  const VAULT_2X = "Coffre-fort de clés (Bitwarden) : les clés d'accès GLOBALES réutilisées entre projets (Cloudflare, Neon, email Resend/Brevo, Anthropic, hébergeur de domaine, etc.) vivent dans le coffre-fort, JAMAIS en clair ni collées dans le chat. Scripts du plugin Hypervibe dans `~/.claude/plugins/marketplaces/local-desktop-app-uploads/hypervibe/scripts/vault/`. AJOUTER une clé : `node <…>/scripts/vault/launch.mjs add --name <SERVICE> --service <Nom> --fields \"api_key:secret\"` (la valeur se saisit dans une fenêtre masquée, jamais via Claude). LIRE une clé : `node <…>/scripts/vault/vault.mjs get <SERVICE> <champ>` (exit 2/3 = coffre verrouillé → `launch.mjs unlock`, exit 4 = absente). Déverrouillage 1×/jour. Les secrets PROPRES à un projet (`DATABASE_URL`, `AUTH_SECRET`…) restent dans le `.env` + Vercel, pas dans le coffre.";
  // 1. The 2.x wording of the vault, its placeholder replaced by the folder of 3.0.1, no fingerprint.
  const h1 = box();
  const f1 = writeGlobal(h1, [["vault-global-keys", VAULT_2X.replaceAll("<…>", OLD), false]]);
  const r1 = runGlobal(h1);
  check("v. l'ancienne règle du coffre, son chemin écrit en dur vers la 3.0.1, est mise à jour, pas gardée comme une retouche", r1.updated.includes("vault-global-keys") && !r1.keptEdited.includes("vault-global-keys") && !read(f1).includes("3.0.1"), JSON.stringify(r1));
  // 2. The same, with a fingerprint written on the placeholder's text (the folder came afterwards).
  const h2 = box();
  const textOf = (id) => rule(id).text;
  const f2 = join(h2, ".claude", "CLAUDE.md");
  mkdirSync(dirname(f2), { recursive: true });
  const withFolder = textOf("no-build-for-verify").replace("`pnpm lint`", `\`node ${OLD}/scripts/x.mjs\` puis \`pnpm lint\``);
  writeFileSync(f2, ["<!-- hypervibe:rules -->", "## R", "", `<!-- rule:no-build-for-verify sha:${shortSha(textOf("no-build-for-verify"))} -->`, `- ${withFolder}`, "<!-- /hypervibe:rules -->", ""].join("\n"));
  const r2 = runGlobal(h2);
  check("v. ... une vraie retouche qui nomme un dossier versionné du plugin reste celle de la personne, et le dossier est signalé", r2.keptEdited.includes("no-build-for-verify") && read(f2).includes(withFolder) && (r2.stalePaths ?? []).some((s) => s.id === "no-build-for-verify" && s.paths.some((p) => p.endsWith("/3.0.1"))), JSON.stringify(r2.stalePaths));
  const r3 = runGlobal(h2, ["--reset", "no-build-for-verify"]);
  check("v. ... et --reset la remet au texte du plugin, sur le oui de la personne seulement", r3.updated.includes("no-build-for-verify") && !read(f2).includes("3.0.1") && read(f2).includes(textOf("no-build-for-verify")), JSON.stringify(r3));
  // 3. The permissions of settings.json that name a former version of this plugin.
  const PERM = join(SCRIPTS, "rules", "stale-permissions.mjs");
  const name = JSON.parse(readFileSync(join(SCRIPTS, "..", ".claude-plugin", "plugin.json"), "utf8")).name;
  const h4 = box();
  const sf = join(h4, ".claude", "settings.json");
  mkdirSync(dirname(sf), { recursive: true });
  const stale = `Bash(node C:/${"Users"}/s/.claude/plugins/cache/m/${name}/3.0.1/scripts/shared-worker/jobs.mjs:*)`;
  const other = `Bash(node C:/${"Users"}/s/.claude/plugins/cache/m/autre-plugin/3.0.1/x.mjs:*)`;
  writeFileSync(sf, JSON.stringify({ permissions: { allow: [stale, other, "Bash(ls:*)"] }, model: "garde" }, null, 2));
  const run = (extra = []) => JSON.parse(execFileSync(process.execPath, [PERM, "--home", h4, "--plugin-dir", "C:/plugins/courant/" + name, ...extra], { encoding: "utf8" }).trim());
  const before = read(sf);
  const p1 = run(["--write"]);
  check("v. une autorisation qui nomme une ancienne version du plugin est trouvée, avec ce qu'elle deviendrait sur la version qui tourne, et celle d'un autre plugin jamais", p1.stale.length === 1 && p1.stale[0].rule === stale && p1.stale[0].becomes.includes(`C:/plugins/courant/${name}/scripts/shared-worker/jobs.mjs`) && !p1.stale.some((x) => x.rule === other), JSON.stringify(p1));
  check("v. ... sans jamais écrire les réglages de Claude Code, même avec --write (promesse de SECURITY.md)", read(sf) === before && !existsSync(`${sf}.hypervibe-backup`) && p1.written === undefined);
}

for (const d of boxes) rmSync(d, { recursive: true, force: true });

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) {
  console.error(`${failures} ECHEC(S)`);
  process.exit(1);
}
