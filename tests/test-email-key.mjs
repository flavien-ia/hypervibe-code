#!/usr/bin/env node
// test-email-key.mjs - A project that still holds the email ACCOUNT's key is told, and offered its
// own (decision 21 of the pass before lot 9; the corrective 3.4.16, reported in the couture by R5c).
//
// The couture already gives each project a key of its own (decision D1: email.mjs project-key,
// rotate-project-key, revoke-project-key, held by test-email-contract.mjs). What the corrective
// added, and this recette holds:
//   1. the facade says which key a project holds (`held-key`): the account's own, its own (the
//      manifest records one), another, or none; the two keys compared in the facade's process,
//      never printed, the account's key read only when the project holds a key, a closed vault and
//      an unreadable manifest said, never taken for an answer;
//   2. the gesture is in the frozen contract by a dated amendment (decision 21), and passes the
//      guardrail like every reading verb;
//   3. the skills use it: /add-email proposes the project's own key to a project that holds the
//      account's, refuses the account's key pasted for a key made by hand, and says to renew the
//      account's key afterwards and to put it back on the clock; /delete-project says there is
//      nothing to revoke then; /rotate-secret and the agent's creation read it too; the security
//      page and the guide say it.
// Senders in memory (fixtures/email-memory.mjs), the account's key a value of this process: no
// network, no vault.
//
//   node tests/test-email-key.mjs

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const SCRIPTS = join(ROOT, "scripts");
const WORK = mkdtempSync(join(tmpdir(), "hv-email-key-"));
process.env.HYPERVIBE_STACK_HOME = join(WORK, "home");

const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const facade = await load("email/email.mjs");
const C = await load("email/contract.mjs");
const { memoryEmail } = await load("../tests/fixtures/email-memory.mjs");

let checks = 0;
let failures = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${ok || !detail ? "" : `   (${String(detail).slice(0, 400)})`}`);
}
async function rejects(promise) {
  try {
    await promise;
    return null;
  } catch (e) {
    return e;
  }
}

// Values assembled here, never a key's shape: the account's key, and a project's.
const ACCOUNT = ["compte", "envoi", "de", "recette"].join("-");
const PROJECT = ["cle", "du", "projet", "boutique"].join("-");
let n = 0;
function project({ key = null, recorded = [], manifest = null } = {}) {
  n += 1;
  const dir = join(WORK, `projet-${n}`);
  mkdirSync(join(dir, ".hypervibe"), { recursive: true });
  if (key !== null) writeFileSync(join(dir, ".env"), `MEMORY_API_KEY=${key}\nMEMORY_FROM_EMAIL=contact@boutique.fr\n`);
  if (manifest !== null) writeFileSync(join(dir, ".hypervibe", "resources.json"), manifest);
  else if (recorded.length) writeFileSync(join(dir, ".hypervibe", "resources.json"), JSON.stringify({ resources: recorded.map((id) => ({ kind: "email-key", id, name: "boutique", provider: "memory" })) }, null, 2));
  return dir;
}

try {
  console.log("── 1. Quelle clé tient le projet (held-key) ──");
  {
    const m = memoryEmail({ domains: { "boutique.fr": "verified" } });
    let reads = 0;
    const account = () => {
      reads += 1;
      return ACCOUNT;
    };
    const open = async (dir, credential = account, mod = m.module) => facade.openEmail({ module: mod, credential, projectDir: dir });

    const none = await facade.heldKey(await open(project()));
    check("un projet sans clé : none, et la clé du compte n'est pas lue", none.holds === "none" && reads === 0 && none.variable === "MEMORY_API_KEY", JSON.stringify(none));
    const acc = await facade.heldKey(await open(project({ key: ACCOUNT })));
    check("un projet qui tient la clé du COMPTE : account (comparée dans le processus)", acc.holds === "account" && reads === 1, JSON.stringify(acc));
    const own = await facade.heldKey(await open(project({ key: PROJECT, recorded: ["k-1"] })));
    check("une autre clé, que le manifeste inscrit comme celle du projet : own", own.holds === "own" && own.recorded.length === 1 && own.recorded[0].id === "k-1", JSON.stringify(own));
    const other = await facade.heldKey(await open(project({ key: PROJECT })));
    check("une autre clé que le manifeste n'inscrit pas : other, avec le niveau du service", other.holds === "other" && other.level === "restricted", JSON.stringify(other));
    const ded = memoryEmail({ restricted: false });
    const byHand = await facade.heldKey(await open(project({ key: PROJECT }), account, ded.module));
    check("... chez un service dont les clés se font à la main : other, niveau dedicated (la clé faite pour le projet)", byHand.holds === "other" && byHand.level === "dedicated", JSON.stringify(byHand));
    const accDed = await facade.heldKey(await open(project({ key: ACCOUNT }), account, ded.module));
    check("... et la clé du compte collée à sa place : account", accDed.holds === "account", JSON.stringify(accDed));
    const answers = JSON.stringify([none, acc, own, other, byHand, accDed]);
    check("jamais une valeur dans la réponse : ni la clé du compte, ni celle du projet (règle 5)", !answers.includes(ACCOUNT) && !answers.includes(PROJECT));
    const closed = await rejects(facade.heldKey(await open(project({ key: PROJECT }), () => {
      throw Object.assign(new Error("The vault is closed"), { code: 2 });
    })));
    check("un coffre fermé quand le projet tient une clé : dit (2), jamais une réponse", closed?.code === 2, closed?.message);
    const noAccount = await rejects(facade.heldKey(await open(project({ key: PROJECT }), () => {
      throw Object.assign(new Error("the memory account's key is not in the vault"), { code: 7 });
    })));
    check("... la clé du compte absente du coffre : dit (7), jamais « other » ni « own »", noAccount?.code === 7, noAccount?.message);
    const broken = await rejects(facade.heldKey(await open(project({ key: PROJECT, manifest: "{ pas du json" }))));
    check("un manifeste illisible : refusé, les clés qu'il inscrit ne se lisent pas (6.32)", broken?.code === 1 && /manifest could not be read/.test(broken.message), broken?.message);

    const quiet = project();
    const r = spawnSync(process.execPath, [join(SCRIPTS, "email", "email.mjs"), "held-key", "--provider", "resend", "--project-dir", quiet], { encoding: "utf8", env: { ...process.env, HYPERVIBE_STACK_HOME: process.env.HYPERVIBE_STACK_HOME } });
    let cli = null;
    try {
      cli = JSON.parse(String(r.stdout).trim().split("\n").pop());
    } catch {
      cli = null;
    }
    check("la commande `email.mjs held-key` répond, sans coffre quand le projet ne tient aucune clé", r.status === 0 && cli?.ok === true && cli.holds === "none" && typeof cli.variable === "string", `${r.status} ${r.stdout} ${r.stderr}`.slice(0, 300));
  }

  console.log("\n── 2. Le contrat et le garde-fou ──");
  {
    check("le geste held-key est au contrat figé (FACADE_GESTURES, passe)", C.FACADE_GESTURES.passes.includes("held-key") && !C.FACADE_GESTURES.asks.some((x) => x.startsWith("held-key")));
    const head = readFileSync(join(SCRIPTS, "email", "contract.mjs"), "utf8");
    check("... par un amendement daté qui cite la décision 21, ses modules et ses recettes", /^\/\/ AMENDED on 24\/10\/2026, by decision 21 of the pass before lot 9/m.test(head) && /test-email-key\.mjs/.test(head) && /test-guard-coverage\.mjs/.test(head));
    const { decide } = await import(pathToFileURL(join(ROOT, "hooks", "rules.mjs")).href);
    const verdict = decide(`node "${join(SCRIPTS, "email", "email.mjs").replace(/\\/g, "/")}" held-key --project-dir .`);
    check("le garde-fou le laisse passer, comme toute lecture de la façade", (verdict?.decision ?? "allow") === "allow", JSON.stringify(verdict));
  }

  console.log("\n── 3. Ce que disent les skills ──");
  {
    const read = (...p) => readFileSync(join(ROOT, ...p), "utf8");
    const addEmail = read("skills", "add-email", "SKILL.md");
    const section = addEmail.slice(addEmail.indexOf("### The project already sends: which key does it hold?"), addEmail.indexOf("### The project already sends: re-configuration menu"));
    check("/add-email : avant le menu, la façade dit quelle clé tient le projet", section.length > 0 && /held-key --provider <PROVIDER> --project-dir "<WEB_DIR>"/.test(section) && ["own", "account", "other", "none"].every((h) => section.includes(`\`holds: "${h}"\``)));
    check("... la clé du compte : la sienne proposée (Step 3b), puis la clé du compte à renouveler et à reposer sur l'horloge (refresh-secrets)", /Step 3b/.test(section) && /renew your account's key/.test(section) && /clock\.mjs" refresh-secrets --machine/.test(section) && /never done for them/.test(section));
    check("... une clé faite à la main : la clé du compte collée par erreur refusée, la fenêtre relancée", /collect-env[\s\S]{0,1200}held-key --provider <PROVIDER>[\s\S]{0,200}`holds: "account"`: the user pasted the sender ACCOUNT's key/.test(addEmail));
    const del = read("skills", "delete-project", "SKILL.md");
    check("/delete-project : un projet d'avant qui tient la clé du compte, rien à révoquer, dit en 4.3 avec le renouvellement et l'horloge", /held-key --project-dir "<project dir>"/.test(del) && /`holds: "account"`: a project set up before 3\.4\.16 holds the sender ACCOUNT's key itself/.test(del) && /A project that held the sender ACCOUNT's key[^\n]*refresh-secrets --machine/.test(del));
    const rot = read("skills", "rotate-secret", "SKILL.md");
    check("/rotate-secret : lit held-key, plus la seule absence d'une clé inscrite (une clé faite à la main n'est jamais prise pour celle du compte)", /email\.mjs" held-key --project-dir "<WEB_DIR>"/.test(rot) && !/\*\*None recorded\*\*/.test(rot) && /`holds: "other"`\*\* at a sender whose keys a person makes/.test(rot));
    const sec = read("SECURITY.md");
    check("SECURITY.md : la clé du compte ne va jamais dans un projet, et la révocation d'une clé d'envoi demande", /The email account's key is a global key that never goes into a project/.test(sec) && /a project's own sending key revoked or replaced included/.test(sec));
    check("les deux pages : les projets d'avant la 3.4.16", /Projects set up before version 3\.4\.16/.test(read("skills", "add-email", "DOC.md")) && /Projets mis en place avant la version 3\.4\.16/.test(read("skills", "add-email", "DOC.fr.md")));
  }
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} vérifications`);
if (failures) {
  console.error(`${failures} ÉCHEC(S)`);
  process.exit(1);
}
