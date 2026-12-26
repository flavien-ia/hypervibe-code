#!/usr/bin/env node
// test-admin-password.mjs - The admin's production password is chosen by its owner in the masked
// window (decision of 20/11/2026): never generated, never written in a file to copy, never in the
// conversation. A site is born sealed (a hash no password opens), admin-password.mjs opens the
// window, pushes only the hash of what was typed, and erases the file the window kept the entry in;
// setup-auth-admin.mjs and the skills follow. No network, no vault, no window: temporary folders,
// stubs, and a stand-in for the window. The same file in the harnesses that build projects.
//
//   node --import ./tests/_no-real-vault.mjs tests/test-admin-password.mjs

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { scryptSync } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const load = (rel) => import(pathToFileURL(join(ROOT, "scripts", rel)).href);
const { main, sealedHash, isSealed, accessState, eraseStage, publication, signinUrl, EXIT, DEV_PASSWORD, devPasswordIsDefault, MIN_LENGTH, STAGE_FILE, STAGE_KEY } = await load("admin-password.mjs");
const { hashPassword } = await load("hash-password.mjs");
const { dotenvLine } = await load("_env-line.mjs");
const { chooseNewPassword, PASSWORD_MIN, PASSWORD_TRIES } = await load("vault/new-password.mjs");
const { REACHES_HOST } = await load("host/credentials.mjs");
// The right to publish is read from the host's status where the hosting is reached through the
// repository: never from a recette, which gives its answer instead.
const allowed = () => ({ may: true });
// The sign-in page is read at the site's host: never by a recette, which gives it instead (a real
// read would reach the host with this machine's sign-in).
const signin = () => "https://atelier.fr/admin/signin";
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 400)})`}`);
}
const verifies = (password, hash) => {
  const [salt, h] = String(hash).split(":");
  return Boolean(salt && h) && scryptSync(password, salt, 64).toString("hex") === h;
};

console.log("── Un site naît scellé ──");
{
  const a = sealedHash();
  const b = sealedHash();
  check("une empreinte scellée a la forme que lit le site (sel:empreinte, en hexadécimal), et deux ne se ressemblent pas", /^[0-9a-f]{32}:[0-9a-f]{128}$/.test(a) && a !== b);
  check("... aucun mot de passe ne l'ouvre : ni celui de développement, ni le vide, ni un mot de passe ordinaire", !verifies(DEV_PASSWORD, a) && !verifies("", a) && !verifies("un-mot-de-passe-ordinaire", a));
  check("... et elle se reconnaît sans rien savoir de secret, là où une vraie empreinte ne passe pas pour scellée", isSealed(a) && isSealed(` ${b}\n`) && !isSealed(hashPassword("un-mot-de-passe-ordinaire")) && !isSealed("") && !isSealed(undefined));
}

const work = mkdtempSync(join(tmpdir(), "hv-admin-"));
const savedStandin = process.env.HYPERVIBE_VAULT_STANDIN;
try {
  const projet = join(work, "projet");
  mkdirSync(projet);
  writeFileSync(join(projet, "package.json"), JSON.stringify({ name: "atelier" }));
  const env = (lines) => writeFileSync(join(projet, ".env"), [...lines, ""].join("\n"));
  env(["ADMIN_USERNAME=patronne", `ADMIN_PASSWORD_HASH_PROD=${sealedHash()}`]);
  const stage = join(projet, STAGE_FILE);
  // What the window does: the entry kept aside in the project, as the real window writes it.
  const types = (password) => () => writeFileSync(stage, `${dotenvLine(STAGE_KEY, password)}\n`, "utf8");
  const closes = () => {};

  check("où en est l'accès, lu dans le .env de la machine : scellé, choisi, inconnu", accessState(projet) === "sealed" && (env([`ADMIN_PASSWORD_HASH_PROD=${hashPassword("un-mot-de-passe-ordinaire")}`]), accessState(projet)) === "chosen" && (env(["ADMIN_USERNAME=patronne"]), accessState(projet)) === "unknown");
  env(["ADMIN_USERNAME=patronne", `ADMIN_PASSWORD_HASH_PROD=${sealedHash()}`]);
  let r = await main(["status", "--project-dir", projet], {});
  check("status : l'état et l'identifiant, rien d'autre", r.code === EXIT.OK && r.out.access === "sealed" && r.out.username === "patronne" && Object.keys(r.out).sort().join() === "access,ok,username", JSON.stringify(r.out));

  console.log("\n── Le mot de passe choisi dans la fenêtre ──");
  const chosen = "Un mot de passe # choisi, avec \"guillemets\" et accents é";
  let pushed = null;
  let asked = null;
  r = await main(["choose", "--project-dir", projet, "--lang", "fr"], { right: allowed, signin, window: (dir, lang) => ((asked = { dir, lang }), types(chosen)()), push: (dir, h) => ((pushed = { dir, h }), { ok: true }) });
  check("choose : la fenêtre s'ouvre sur le projet, dans la langue de la personne, et l'empreinte de ce qu'elle a tapé est poussée", r.code === EXIT.OK && r.out.ok && r.out.access === "chosen" && asked?.dir === projet && asked.lang === "fr" && pushed?.dir === projet && verifies(chosen, pushed.h), JSON.stringify(r.out));
  check("... un mot de passe avec dièse, guillemets, espaces et accents revient tel qu'il a été tapé", verifies(chosen, pushed?.h) && !verifies(chosen.trim().replace(/ é$/, ""), pushed?.h));
  check("... la réponse ne porte ni le mot de passe ni son empreinte, et dit qu'il marche au prochain déploiement", !JSON.stringify(r.out).includes(chosen) && !JSON.stringify(r.out).includes(String(pushed?.h).split(":")[1]) && r.out.activeAfter === "next-deployment" && r.out.signin === "https://atelier.fr/admin/signin" && JSON.stringify(r.out.pushed) === '["ADMIN_PASSWORD_HASH_PROD"]');
  check("... le fichier où la fenêtre gardait la saisie est effacé, et aucun fichier n'a été écrit ailleurs dans le projet", !existsSync(stage) && readdirSync(projet).sort().join() === ".env,package.json", readdirSync(projet).join());

  pushed = null;
  r = await main(["choose", "--project-dir", projet], { right: allowed, signin, window: closes, push: () => ((pushed = true), { ok: true }) });
  check("la fenêtre fermée sans mot de passe : rien n'est poussé, et la réponse dit que l'espace reste fermé à tous", r.code === EXIT.FAILED && r.out.reason === "closed" && r.out.access === "sealed" && pushed === null && /stays closed to everyone/.test(r.out.error ?? ""), JSON.stringify(r.out));
  env(["ADMIN_USERNAME=patronne", `ADMIN_PASSWORD_HASH_PROD=${hashPassword("celui-d-avant-qui-marche")}`]);
  r = await main(["choose", "--project-dir", projet], { right: allowed, signin, window: closes, push: () => ((pushed = true), { ok: true }) });
  check("... avec un mot de passe déjà choisi : il reste valable, et rien ne dit que l'espace est fermé", r.out.reason === "closed" && r.out.access === "chosen" && pushed === null && !/stays closed/.test(r.out.error ?? ""), JSON.stringify(r.out));

  // An entry left by a window that was interrupted is never taken for the new one.
  writeFileSync(stage, `${dotenvLine(STAGE_KEY, "une-saisie-restee-d-avant")}\n`, "utf8");
  r = await main(["choose", "--project-dir", projet], { right: allowed, signin, window: closes, push: () => ((pushed = true), { ok: true }) });
  check("une saisie restée d'une fenêtre interrompue n'est jamais prise pour la nouvelle, et son fichier est effacé", r.out.reason === "closed" && pushed === null && !existsSync(stage), JSON.stringify(r.out));

  r = await main(["choose", "--project-dir", projet], { right: allowed, signin, window: types("trop-court"), push: () => ((pushed = true), { ok: true }) });
  check(`un mot de passe de moins de ${MIN_LENGTH} caractères : refusé, rien poussé, le fichier effacé`, r.code === EXIT.FAILED && r.out.reason === "too-short" && r.out.min === MIN_LENGTH && MIN_LENGTH === 12 && pushed === null && !existsSync(stage), JSON.stringify(r.out));
  r = await main(["choose", "--project-dir", projet], { right: allowed, signin, window: types(chosen), push: () => ({ ok: false }) });
  check("une empreinte qui ne part pas : dit, avec la commande pour la renvoyer depuis .env sans la montrer, et le fichier effacé quand même", r.code === EXIT.FAILED && r.out.reason === "push-failed" && /grep '\^ADMIN_PASSWORD_HASH_PROD='/.test(r.out.error ?? "") && !existsSync(stage) && !JSON.stringify(r.out).includes(chosen), JSON.stringify(r.out));
  let threw = false;
  try {
    await main(["choose", "--project-dir", projet], { right: allowed, signin, window: () => { types(chosen)(); throw new Error("la fenêtre a planté"); }, push: () => ({ ok: true }) });
  } catch {
    threw = true;
  }
  check("... et même si l'ouverture de la fenêtre échoue en route, rien de lisible ne reste", threw && !existsSync(stage));
  writeFileSync(stage, "x", "utf8");
  check("eraseStage : écrit par-dessus puis retiré, et dit quand il n'y avait rien", eraseStage(projet).erased === true && !existsSync(stage) && eraseStage(projet).erased === false);

  pushed = null;
  r = await main(["rotate", "--project-dir", projet], { right: allowed, signin, window: types(chosen), push: (dir, h) => ((pushed = { h }), { ok: true }) });
  check("rotate, le nom que portent les CLAUDE.md des projets d'avant, ouvre la même fenêtre : plus aucun mot de passe généré", r.code === EXIT.OK && r.out.access === "chosen" && verifies(chosen, pushed?.h) && r.out.file === undefined, JSON.stringify(r.out));
  r = await main(["rotate"], {});
  check("sans dossier de projet : usage, exit 5", r.code === EXIT.USAGE);
  r = await main(["generate", "--project-dir", projet], {});
  check("... et aucun verbe ne génère de mot de passe", r.code === EXIT.USAGE && !/generate/i.test(r.out.error ?? ""));

  console.log("\n── La vraie ligne de commande de la fenêtre ──");
  {
    // The real launcher, with a stand-in for the window (HYPERVIBE_VAULT_STANDIN): what it is asked.
    const seen = join(work, "vu.json");
    const standin = join(work, "fenetre.mjs");
    writeFileSync(standin, [
      'import { writeFileSync } from "node:fs";',
      'import { join } from "node:path";',
      "const args = process.argv.slice(2);",
      `writeFileSync(${JSON.stringify(seen)}, JSON.stringify(args), "utf8");`,
      'const at = (name) => args[args.indexOf(name) + 1];',
      `writeFileSync(join(at("--project-dir"), at("--file")), "${STAGE_KEY}=celui-que-la-personne-tape\\n", "utf8");`,
      "",
    ].join("\n"), "utf8");
    process.env.HYPERVIBE_VAULT_STANDIN = standin;
    pushed = null;
    r = await main(["choose", "--project-dir", projet, "--lang", "fr"], { right: allowed, signin, push: (dir, h) => ((pushed = { h }), { ok: true }) });
    const args = existsSync(seen) ? JSON.parse(readFileSync(seen, "utf8")) : [];
    const keys = args[args.indexOf("--keys") + 1] ?? "";
    check("la fenêtre est demandée au lanceur du coffre : un champ de type « password », gardé à part, avec sa longueur minimale et la langue", r.code === EXIT.OK && args[0] === "collect-env" && keys.startsWith(`${STAGE_KEY}:password:`) && args[args.indexOf("--file") + 1] === STAGE_FILE && args[args.indexOf("--min-length") + 1] === String(MIN_LENGTH) && args[args.indexOf("--lang") + 1] === "fr" && args[args.indexOf("--project-dir") + 1] === projet, JSON.stringify(args));
    check("... sous un libellé en français, sans accent ni apostrophe (il traverse une ligne de commande), et l'empreinte poussée est celle de la saisie", /^[A-Za-z ]+$/.test(keys.split(":").slice(2).join(":")) && /Mot de passe administrateur/.test(keys) && verifies("celui-que-la-personne-tape", pushed?.h) && !existsSync(stage), keys);
    r = await main(["choose", "--project-dir", projet, "--lang", "de"], { right: allowed, signin, push: () => ({ ok: true }) });
    const keysDe = JSON.parse(readFileSync(seen, "utf8"));
    check("... une langue que la fenêtre ne parle pas : le libellé anglais", /Admin password of the site online/.test(keysDe[keysDe.indexOf("--keys") + 1]));
    if (savedStandin === undefined) delete process.env.HYPERVIBE_VAULT_STANDIN;
    else process.env.HYPERVIBE_VAULT_STANDIN = savedStandin;
  }

  console.log("\n── Deux saisies, masquées ──");
  {
    const script = (entries) => {
      const said = [];
      let i = 0;
      const next = async () => entries[i++] ?? "";
      return { io: { askFirst: next, askAgain: next, say: (w) => said.push(w) }, said, asked: () => i };
    };
    let s = script(["un-mot-de-passe-solide", "un-mot-de-passe-solide"]);
    check("deux saisies identiques : le mot de passe est pris, sans un mot de plus", (await chooseNewPassword(s.io)) === "un-mot-de-passe-solide" && s.said.length === 0 && PASSWORD_MIN === MIN_LENGTH);
    s = script(["un-mot-de-passe-solide", "un-mot-de-passe-solidd", "un-mot-de-passe-solide", "un-mot-de-passe-solide"]);
    check("une faute de frappe à la seconde saisie : dit, et les deux saisies sont redemandées", (await chooseNewPassword(s.io)) === "un-mot-de-passe-solide" && s.said.join() === "passwordMismatch" && s.asked() === 4);
    s = script(["court", "un-mot-de-passe-solide", "un-mot-de-passe-solide"]);
    check("un mot de passe trop court est refusé avant la seconde saisie", (await chooseNewPassword(s.io)) === "un-mot-de-passe-solide" && s.said.join() === "passwordTooShort" && s.asked() === 3);
    s = script(["a", "b", "c", "d", "e", "f", "g"]);
    check(`${PASSWORD_TRIES} essais sans deux saisies identiques : rien n'est pris`, (await chooseNewPassword({ ...s.io, min: 1 })) === null && s.said.length === PASSWORD_TRIES && PASSWORD_TRIES === 3);
    s = script(["éééééééééééé", "éééééééééééé"]);
    check("la longueur se compte en caractères, comme la personne les compte", (await chooseNewPassword(s.io)) === "éééééééééééé");

    const window = read("scripts/vault/interactive.mjs");
    const texts = read("scripts/vault/i18n.mjs");
    check("la fenêtre : le type « password » passe par ces deux saisies, masquées l'une et l'autre", /askFirst: \(\) => promptMasked\(/.test(window) && /askAgain: \(\) => promptMasked\(/.test(window) && /s\.type === "password"\s*\?\s*await promptNewPassword\(/.test(window));
    check("... et n'existe que gardé à part (--file) : un mot de passe choisi n'arrive jamais lisible dans le .env ni chez l'hébergeur", /!\(s\.type === "password" && staged\)/.test(window));
    const strings = [...texts.matchAll(/^\s+(password[A-Za-z]+): "(.*)",$/gm)];
    check("... ses phrases existent en français et en anglais, sans accent (la console les abîme)", strings.length === 12 && strings.every((m) => /^[\x20-\x7e]*$/.test(m[2])) && /Tu le tapes deux fois/.test(texts) && /You type it twice/.test(texts), strings.filter((m) => !/^[\x20-\x7e]*$/.test(m[2])).map((m) => m[1]).join());
  }

  console.log("\n── Sans personne devant l'écran : depuis le coffre ──");
  {
    let windowOpened = false;
    const opens = () => { windowOpened = true; };
    const vault = (item, field) => {
      if (item === "DEMO_ADMIN" && field === "password") return "celui-que-le-coffre-garde";
      if (item === "DEMO_ADMIN" && field === "scene") return "un-autre-champ-du-coffre";
      throw Object.assign(new Error("absent"), { code: 4 });
    };
    pushed = null;
    r = await main(["choose", "--project-dir", projet, "--from-vault", "DEMO_ADMIN"], { right: allowed, signin, window: opens, readVault: vault, push: (dir, h) => ((pushed = { h }), { ok: true }) });
    check("--from-vault : le mot de passe que sa propriétaire a rangé au coffre, lu par le script, sans fenêtre ni valeur dans une commande", r.code === EXIT.OK && r.out.access === "chosen" && verifies("celui-que-le-coffre-garde", pushed?.h) && windowOpened === false && !JSON.stringify(r.out).includes("celui-que-le-coffre-garde"), JSON.stringify(r.out));
    r = await main(["choose", "--project-dir", projet, "--from-vault", "DEMO_ADMIN:scene"], { right: allowed, signin, window: opens, readVault: vault, push: (dir, h) => ((pushed = { h }), { ok: true }) });
    check("... un autre champ se nomme après deux-points", r.code === EXIT.OK && verifies("un-autre-champ-du-coffre", pushed?.h));
    pushed = null;
    r = await main(["choose", "--project-dir", projet, "--from-vault", "ABSENT"], { right: allowed, signin, window: opens, readVault: vault, push: () => ((pushed = true), { ok: true }) });
    check("... un élément que le coffre n'a pas : code 4, rien de poussé, et la façon de l'y ranger", r.code === EXIT.NOT_FOUND && r.out.reason === "not-in-vault" && pushed === null && /launch\.mjs add --name ABSENT/.test(r.out.error ?? ""), JSON.stringify(r.out));
    r = await main(["choose", "--project-dir", projet, "--from-vault", "DEMO_ADMIN"], { right: allowed, signin, window: opens, readVault: () => { throw Object.assign(new Error("fermé"), { code: 2 }); }, push: () => ((pushed = true), { ok: true }) });
    check("... un coffre fermé est une réponse à part (code 2), jamais un mot de passe inventé à la place", r.code === EXIT.LOCKED && r.out.reason === "vault-closed" && pushed === null && windowOpened === false, JSON.stringify(r.out));
  }

  console.log("\n── Refermer l'accès ──");
  pushed = null;
  r = await main(["seal", "--project-dir", projet], { right: allowed, push: (dir, h) => ((pushed = { h }), { ok: true }) });
  check("seal : une empreinte scellée est poussée, l'espace est fermé à tous au prochain déploiement", r.code === EXIT.OK && r.out.access === "sealed" && isSealed(pushed?.h) && r.out.activeAfter === "next-deployment" && !JSON.stringify(r.out).includes(pushed.h), JSON.stringify(r.out));

  console.log("\n── Qui peut publier ──");
  // Where the hosting is reached through the repository (the collaborator's harness), a production
  // variable is for whoever may publish: the right is read BEFORE the window opens (lot 8, 8d).
  pushed = null;
  let opened = false;
  const refused = () => ({ may: false, mayPublish: false, reason: "you may not publish to production on this project" });
  r = await main(["choose", "--project-dir", projet], { right: refused, signin, window: () => { opened = true; }, push: () => ((pushed = true), { ok: true }) });
  check("sans le droit de publier : refusé avant tout, la fenêtre ne s'ouvre pas, rien n'est poussé", r.code === EXIT.FAILED && r.out.reason === "may-not-publish" && r.out.mayPublish === false && opened === false && pushed === null && /nothing was asked nor changed/.test(r.out.error ?? ""), JSON.stringify(r.out));
  r = await main(["seal", "--project-dir", projet], { right: refused, push: () => ((pushed = true), { ok: true }) });
  check("... et refermer l'accès demande le même droit", r.code === EXIT.FAILED && r.out.reason === "may-not-publish" && pushed === null);
  const asks = [];
  const run = (out) => (cmd, args) => (asks.push(args.join(" ")), { status: 0, stdout: typeof out === "string" ? out : JSON.stringify(out) });
  check("hébergement joint en direct (solo) : rien à demander, rien n'est lancé", publication(projet, { reaches: "direct", run: () => { throw new Error("lancé"); } }).may === true);
  const yes = publication(projet, { reaches: "forge", run: run({ repo: "o/r", mayPublish: true }) });
  check("par le dépôt : le statut de l'hébergement dit qui peut publier", yes.may === true && asks.some((a) => /host[\\/]host\.mjs status$/.test(a)), asks.join(" | "));
  const no = publication(projet, { reaches: "forge", run: run({ repo: "o/r", mayPublish: false }) });
  check("... sans le droit : refusé, dit comme tel", no.may === false && no.mayPublish === false);
  const unread = publication(projet, { reaches: "forge", run: run("pas du JSON") });
  check("... un droit illisible n'est pas un droit", unread.may === false && unread.mayPublish === null && /could not be read/.test(unread.reason));

  // The sign-in page: read at the site's host, never in the .env, which keeps the development
  // address (decision 3 of the pass before lot 9). A production address left in it is never read.
  writeFileSync(join(projet, ".env"), "NEXT_PUBLIC_APP_URL=https://ancienne-adresse.fr\n");
  asks.length = 0;
  const lu = signinUrl(projet, { reaches: "direct", run: run({ url: "https://atelier.fr/" }) });
  check("la page de connexion se lit chez l'hébergeur du site (host.mjs address), jamais dans le .env (décision 3)", lu === "https://atelier.fr/admin/signin" && asks.some((a) => /host[\\/]host\.mjs address --project-dir/.test(a)), `${lu} | ${asks.join(" | ")}`);
  const jamais = signinUrl(projet, { reaches: "direct", run: () => ({ status: 4, stdout: JSON.stringify({ error: "never deployed" }) }) });
  check("... un site jamais mis en production : aucune page (jamais l'adresse du .env)", jamais === null, String(jamais));
  const parLeDepot = signinUrl(projet, { reaches: "forge", run: () => { throw new Error("lancé"); } });
  check("... par le dépôt (le poste d'un collaborateur) : rien n'est lancé, la page dite en mots", parLeDepot === null);
  const salt = "00112233445566778899aabbccddeeff";
  const devHash = `${salt}:${scryptSync(DEV_PASSWORD, salt, 64).toString("hex")}`;
  check("le mot de passe de développement reconnu à son empreinte, un autre non, rien sans empreinte", devPasswordIsDefault(devHash) === true && devPasswordIsDefault(`${salt}:${scryptSync("autre", salt, 64).toString("hex")}`) === false && devPasswordIsDefault(undefined) === null);
} finally {
  if (savedStandin === undefined) delete process.env.HYPERVIBE_VAULT_STANDIN;
  else process.env.HYPERVIBE_VAULT_STANDIN = savedStandin;
  rmSync(work, { recursive: true, force: true });
}

console.log("\n── Plus aucun mot de passe généré, plus aucun fichier à recopier ──");
const script = read("scripts/admin-password.mjs");
check("admin-password.mjs ne génère plus de mot de passe et n'écrit plus de fichier pour la personne", !/generatePassword|writeCredentialsFile|credentialsDir|downloadsDir|newAdminPassword/.test(script) && !existsSync(join(ROOT, "scripts", "downloads-dir.mjs")));
const setup = read("scripts/setup-auth-admin.mjs");
check("setup-auth-admin.mjs fait naître le site scellé : aucune empreinte de mot de passe, aucun fichier, et sa réponse le dit", /state\.prodHash = sealedHash\(\);/.test(setup) && /adminAccess: "sealed"/.test(setup) && !/prodPassword|credentialsFile|writeCredentialsFile|newAdminPassword/.test(setup));
{
  const preflight = setup.slice(setup.indexOf("async function preflight()"), setup.indexOf("async function", setup.indexOf("async function preflight()") + 10));
  check("... et lit le droit de publier dès son premier pas, avant d'installer ou d'écrire quoi que ce soit", /publication\(WEB_DIR\)/.test(preflight) && /if \(!right\.may\)/.test(preflight));
}
// Where the hosting is reached through the repository, the accounts and the 2FA push a production
// secret at their last step too: the same right, read at their first (final review, 6.7).
if (REACHES_HOST === "forge") {
  for (const rel of ["setup-auth-users.mjs", "setup-2fa.mjs"]) {
    const src = read(`scripts/${rel}`);
    const preflight = src.slice(src.indexOf("async function preflight()"), src.indexOf("async function", src.indexOf("async function preflight()") + 10));
    check(`${rel} lit lui aussi le droit de publier dès son premier pas, avant d'installer ou d'écrire quoi que ce soit (revue finale 6.7)`, /publication\(WEB_DIR\)/.test(preflight) && /if \(!right\.may\)/.test(preflight) && /Nothing was installed nor written/.test(preflight));
  }
}
const skill = read("skills/_setup-auth-admin/SKILL.md");
check("_setup-auth-admin : le site naît scellé, puis la personne choisit dans la fenêtre masquée (deux saisies), après avoir dit oui", /adminAccess":"sealed"/.test(skill) && /admin-password\.mjs" choose --project-dir "<WEB_DIR>" --lang <LANG>/.test(skill) && /wait for their yes/.test(skill) && /twice, hidden/.test(skill));
check("... depuis /bootstrap, la fenêtre ne s'ouvre pas pendant la phase sans personne : /bootstrap le fait à la fin", /\*\*Called from `\/bootstrap`\*\* \(`FROM_BOOTSTRAP`\): do nothing here/.test(skill));
check("... une fenêtre fermée est dite en clair, avec le geste qui la rattrape ; jamais de mot de passe demandé, généré ni tapé dans une commande", /stays closed to everyone, you included, until you choose a password/.test(skill) && /I choose my admin password/.test(skill) && /Never ask for the production password, never offer to generate one, never type one in a command/.test(skill));
check("... le CLAUDE.md du projet porte le geste (choose, status, seal), pour une session d'après", /admin-password\.mjs" choose --project-dir <app folder>/.test(skill) && /admin-password\.mjs" status --project-dir <app folder>/.test(skill) && /admin-password\.mjs" seal --project-dir <app folder>/.test(skill));
check("... et ne cherche pas dans une sortie des valeurs qui n'y sont pas (3.4.13)", !/visible in the logs|visibles dans les logs/i.test(skill) && /without showing them|sans les afficher/.test(skill));
const boot = read("skills/bootstrap/SKILL.md");
check("/bootstrap : à la fin, « ce que vous seul pouvez faire » fait choisir le mot de passe, et c'est la question sur laquelle le récapitulatif s'arrête", /\*\*4\. Choose your admin password\*\*/.test(boot) && /Shall I open the window now\?/.test(boot) && /it is the question this summary ends on/.test(boot) && /admin-password\.mjs" choose --project-dir "<WEB_DIR>" --lang <LANG>/.test(boot));
check("... la fenêtre fermée : le site reste en ligne avec un accès que personne n'a, c'est dit, et un geste simple le rattrape", /Your site stays online, and its admin space stays closed to everyone, you included, until you choose a password/.test(boot) && /tell me 'I choose my admin password'/.test(boot));
check("... le mot de passe choisi ne marche qu'après une remise en ligne, annoncée avec sa vraie durée", /must be deployed once more to read the new hash/.test(boot) && /5 to 10 minutes/.test(boot) && /wait-deploy\.mjs/.test(boot));
check("... plus aucun mot de passe généré ni fichier à recopier dans le récapitulatif", !/The admin password for production is/.test(boot) && !/<generated password>/.test(boot) && !/CREDENTIALS_FILE|credentialsFile|Save the prod admin password/.test(boot) && /No password is ever generated for the person, none is written in a file/.test(boot));
const addAuth = read("skills/add-auth/SKILL.md");
check("/add-auth : changer le mot de passe, et l'admin ajouté à des comptes, passent par la même fenêtre", (addAuth.match(/admin-password\.mjs" choose/g) ?? []).length >= 1 && /admin-password\.mjs" seal --project-dir <app folder>/.test(addAuth) && /`FROM_BOOTSTRAP` when this skill was called from `\/bootstrap`/.test(addAuth) && !/show the PROD password ONCE|afficher le PROD password UNE fois/.test(addAuth));
check("... et dit d'abord quand personne n'a encore choisi (status : sealed)", /admin-password\.mjs" status --project-dir "<WEB_DIR>"` answers `access: "sealed"`/.test(addAuth));
const rotate = read("skills/rotate-secret/SKILL.md");
check("/rotate-secret : le mot de passe admin se renouvelle par la fenêtre, attend un déploiement, et peut être refermé en cas de fuite", /Strategy = `admin-password`/.test(rotate) && /admin-password\.mjs" choose --project-dir "<WEB_DIR>" --lang <LANG>/.test(rotate) && /deployed again/.test(rotate) && /admin-password\.mjs" seal --project-dir "<WEB_DIR>"/.test(rotate));
{
  const description = /^description: (.*)$/m.exec(read("skills/_hash-password/SKILL.md"))?.[1] ?? "";
  check("_hash-password : sa description dit que le mot de passe admin n'est jamais généré, et ne parle plus d'un fichier", /never generated/.test(description) && /admin-password\.mjs choose/.test(description) && !/downloads folder/.test(description), description.slice(0, 300));
}
{
  // No skill runs --generate where its output is read, has a password displayed, sends the person
  // to a file of their downloads folder for it, nor calls the verb that used to write that file.
  const skillsDir = join(ROOT, "skills");
  const fautives = readdirSync(skillsDir).filter((d) => {
    const files = ["SKILL.md", "DOC.md", "DOC.fr.md"].map((f) => join(skillsDir, d, f)).filter(existsSync);
    return files.some((f) => {
      const t = readFileSync(f, "utf8");
      // "ONCE": the skills only (a page may say that a provider displays a key once).
      return /hash-password\.mjs" --generate/.test(t) || (f.endsWith("SKILL.md") && /password=`? ONCE|plain password ONCE|display it ONCE|afficher le `password=`|l'afficher UNE fois/i.test(t)) || /admin-password\.mjs"? rotate/.test(t) || /credentialsFile|CREDENTIALS_FILE|FICHIER_IDENTIFIANTS/.test(t) || /(password|mot de passe)[^.\n]{0,160}(downloads folder|dossier de téléchargements)/i.test(t);
    });
  });
  check("aucune skill ni page ne fait générer, afficher ou aller chercher dans un fichier un mot de passe admin", fautives.length === 0, fautives.join(", "));
}
{
  const docs = `${read("skills/add-auth/DOC.md")}\n${read("skills/add-auth/DOC.fr.md")}`;
  check("les pages de /add-auth : la personne choisit, dans une fenêtre que Claude ne voit pas, et une fenêtre fermée se rattrape", /in a window Claude cannot see\}\}/.test(docs) && /dans une fenêtre que Claude ne voit pas\}\}/.test(docs) && /ask Claude to open the window again/.test(docs) && /demandez à Claude de rouvrir la fenêtre/.test(docs));
}
{
  const projet = mkdtempSync(join(tmpdir(), "hv-rotation-"));
  try {
    writeFileSync(join(projet, ".env"), "ADMIN_PASSWORD_HASH_PROD=a:b\nADMIN_USERNAME=admin\n");
    const r = spawnSync(process.execPath, [join(ROOT, "scripts", "list-rotatable-secrets.mjs"), "--json"], { cwd: projet, encoding: "utf8", windowsHide: true });
    const list = JSON.parse(r.stdout || "[]");
    const admin = list.find((x) => x.key === "ADMIN_PASSWORD_HASH_PROD");
    check("la liste des clés renouvelables propose le mot de passe admin de production", Boolean(admin) && admin.special === "admin-password", r.stdout.slice(0, 300));
  } finally {
    rmSync(projet, { recursive: true, force: true });
  }
}
{
  const r = spawnSync(process.execPath, [join(ROOT, "scripts", "hash-password.mjs")], { input: "Admin1234!", encoding: "utf8", windowsHide: true });
  check("hash-password.mjs garde sa ligne de commande : l'empreinte d'un mot de passe lu sur l'entrée", r.status === 0 && verifies("Admin1234!", r.stdout));
}

console.log(`\n${checks - failures}/${checks} checks`);
process.exitCode = failures ? 1 : 0;
