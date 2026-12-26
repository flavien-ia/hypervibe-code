#!/usr/bin/env node
// test-push-env-remove.mjs - push-env-vars.mjs : l'aide, le retrait outillé d'une variable, et le
// rappel qu'une valeur déjà connue de l'hébergeur ne compte qu'au prochain déploiement.
//
// Le script est lancé pour de vrai, dans un dossier temporaire. Un projet relié atteint son site
// par la façade de l'hébergeur, ici une copie de son API servie en boucle locale. Aucun réseau
// au-delà, aucun compte, aucun coffre.
//
//   node tests/test-push-env-remove.mjs

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fakeVercel, serveFake } from "./fixtures/fake-vercel.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HELPER = join(ROOT, "scripts", "push-env-vars.mjs");
const JETON = "jeton-de-recette-retrait";
const DEPART = "AUTRE=1\nA_RETIRER=ancienne\nB_RETIRER=aussi\nGARDEE=oui\n";

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 500)})`}`);
}

// ── le faux hébergeur : un compte, un site, ses variables ──
const v = fakeVercel({ token: JETON, teams: [{ id: "team_recette", slug: "recette", name: "Recette", plan: "pro" }] });
const site = v.project({ name: "site-recette", accountId: "team_recette" });
const serveur = await serveFake(v);
const CHEZ = [
  { key: "A_RETIRER", value: "a", type: "encrypted", target: ["production", "preview"] },
  { key: "A_RETIRER", value: "a-dev", type: "encrypted", target: ["development"] },
  { key: "GARDEE", value: "g", type: "encrypted", target: ["production", "preview"] },
];
/** Remet les variables du site à leur état de départ, puis rend ce que l'hébergeur garde. */
function poser(entrees = CHEZ) {
  const liste = v.env(site.id);
  liste.length = 0;
  entrees.forEach((e, i) => liste.push({ id: `env_depart_${i}`, gitBranch: null, ...e, target: [...e.target] }));
}
const chez = () => v.env(site.id).map((e) => ({ key: e.key, target: [...e.target].sort() }));

/** Un lancement du script dans un dossier neuf. `lie` : le dossier est relié à son site. */
function lancer(args, { lie = false, depart = DEPART, depot = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hv-push-env-"));
  if (depart !== null) writeFileSync(join(dir, ".env"), depart);
  if (depot) mkdirSync(join(dir, ".git"));
  if (lie) {
    mkdirSync(join(dir, ".vercel"));
    writeFileSync(join(dir, ".vercel", "project.json"), JSON.stringify({ projectId: site.id, orgId: "team_recette" }));
  }
  // Les options de recette du module : aucune pause entre deux essais, jamais la connexion de la machine.
  mkdirSync(join(dir, ".hypervibe"));
  writeFileSync(join(dir, ".hypervibe", "stack.json"), JSON.stringify({ host: { provider: "vercel", retryDelays: [0], noLocalCli: true } }));
  const avant = v.calls.length;
  const env = { ...process.env, VERCEL_TOKEN: JETON, HYPERVIBE_HOST_API: serveur.url, HYPERVIBE_STACK_HOME: dir };
  return new Promise((fini) => {
    const p = spawn(process.execPath, [HELPER, ...args], { cwd: dir, env, windowsHide: true });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("close", (code) => {
      const local = existsSync(join(dir, ".env")) ? readFileSync(join(dir, ".env"), "utf8") : null;
      const ignore = existsSync(join(dir, ".gitignore"));
      const ignoreTexte = ignore ? readFileSync(join(dir, ".gitignore"), "utf8") : "";
      const garde = existsSync(join(dir, ".env.removed")) ? readFileSync(join(dir, ".env.removed"), "utf8") : null;
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      fini({ code, stdout, stderr, sortie: stdout + stderr, local, ignore, ignoreTexte, garde, appels: v.calls.slice(avant) });
    });
    p.stdin.end("");
  });
}
const dit = (r) => `code ${r.code} | ${r.sortie.slice(-320)} | ${JSON.stringify(chez())}`;

try {
  console.log("── L'aide ──");
  let r = await lancer(["--help"]);
  check("--help : l'usage complet, code 0, rien d'écrit", r.code === 0 && /--remove KEY/.test(r.stdout) && /--target=<envs>/.test(r.stdout) && /--no-local/.test(r.stdout) && r.local === DEPART && r.appels.length === 0, dit(r));
  r = await lancer(["-h"]);
  check("-h de même (il était pris pour une paire KEY=VALUE mal formée)", r.code === 0 && /Usage:/.test(r.stdout) && !/Invalid arg/.test(r.sortie), dit(r));

  console.log("\n── Retirer, sans site relié ──");
  r = await lancer(["--remove", "A_RETIRER", "B_RETIRER"]);
  check("les deux lignes quittent le .env, les autres ne bougent pas, code 0", r.code === 0 && r.local === "AUTRE=1\nGARDEE=oui\n", `${r.code} ${JSON.stringify(r.local)}`);
  check("... et un retrait ne crée ni .gitignore ni .env", r.ignore === false);
  check("... mais les lignes retirées sont d’abord copiées dans .env.removed, datées (l’hébergeur ne rend jamais une valeur)", /^# removed on .+ by push-env-vars --remove A_RETIRER B_RETIRER\nA_RETIRER=ancienne\nB_RETIRER=aussi\n$/.test(r.garde ?? "") && /copied first into \.env\.removed/.test(r.sortie), JSON.stringify(r.garde));
  r = await lancer(["--remove", "A_RETIRER"], { depot: true });
  check("dans un dépôt, .env.removed est ignoré par git (un .gitignore qui le nomme)", r.code === 0 && r.ignoreTexte.split("\n").includes(".env.removed") && /^# removed on .+\nA_RETIRER=ancienne\n$/.test(r.garde ?? ""), JSON.stringify([r.ignoreTexte, r.garde]));
  r = await lancer(["--remove", "ABSENTE"]);
  check("une variable qui n'y est pas : rien n'est réécrit, code 0, et aucun « retiré » n'est annoncé", r.code === 0 && r.local === DEPART && r.garde === null && /Nothing to remove/.test(r.sortie) && /Nothing removed: ABSENTE is not in the local \.env/.test(r.sortie) && !/✅ Removed/.test(r.sortie), dit(r));
  r = await lancer(["--remove", "A_RETIRER"], { depart: null });
  check("sans .env : rien n'est créé", r.code === 0 && r.local === null, dit(r));
  r = await lancer(["--remove", "A_RETIRER", "--no-local"]);
  check("--no-local sans site relié : rien n'est retiré nulle part, jamais un succès", r.code === 1 && r.local === DEPART && /Nothing removed/.test(r.sortie), dit(r));
  r = await lancer(["--remove", "A_RETIRER", "--target=preview"]);
  check("--remove avec --target sans site relié : rien n'est retiré nulle part, jamais un succès", r.code === 1 && r.local === DEPART && /Nothing removed/.test(r.sortie), dit(r));

  console.log("\n── Ce qu'un retrait refuse ──");
  r = await lancer(["--remove", "A_RETIRER=valeur"]);
  check("une paire KEY=VALUE avec --remove : refusée, rien ne bouge, et la valeur n'est pas répétée", r.code === 1 && r.local === DEPART && /never KEY=VALUE/.test(r.sortie) && !/valeur/.test(r.sortie), dit(r));
  r = await lancer(["--remove"]);
  check("--remove sans nom : refusé", r.code === 1 && r.local === DEPART, dit(r));
  r = await lancer(["--remove", "A_RETIRER", "--stdin"]);
  check("--remove avec --stdin : refusé, rien ne bouge", r.code === 1 && r.local === DEPART, dit(r));
  r = await lancer(["--remove", "pas-un-nom"]);
  check("un nom qui n'en est pas un : refusé", r.code === 1 && r.local === DEPART, dit(r));

  console.log("\n── Retirer chez l'hébergeur ──");
  poser();
  r = await lancer(["--remove", "A_RETIRER"], { lie: true });
  check("la variable quitte tous les environnements de l'hébergeur et le .env ; la voisine reste", r.code === 0 && JSON.stringify(chez()) === JSON.stringify([{ key: "GARDEE", target: ["preview", "production"] }]) && r.local === "AUTRE=1\nB_RETIRER=aussi\nGARDEE=oui\n", dit(r));
  check("... rien n'est créé chez l'hébergeur (aucune valeur n'est envoyée)", !r.appels.some((a) => a.method === "POST"), JSON.stringify(r.appels.map((a) => a.method)));
  check("... et la dernière ligne dit que le déploiement en ligne la garde jusqu'au prochain", /until the NEXT deployment/.test(r.stdout), r.stdout.slice(-300));

  poser();
  r = await lancer(["--remove", "A_RETIRER", "--target=preview"], { lie: true });
  check("--target=preview : seule la préversion la perd, la production la garde", r.code === 0 && JSON.stringify(chez()) === JSON.stringify([{ key: "A_RETIRER", target: ["production"] }, { key: "A_RETIRER", target: ["development"] }, { key: "GARDEE", target: ["preview", "production"] }]), dit(r));
  check("... et le .env de la machine garde sa ligne : « retire-la de la préversion » ne casse pas le poste", r.local === DEPART && /the local \.env is left as it is/.test(r.stdout) && /\(preview\)/.test(r.stdout), dit(r));

  poser();
  r = await lancer(["--remove", "INCONNUE"], { lie: true });
  check("une variable inconnue de l'hébergeur : un succès, dit tel, sans promettre de prochain déploiement", r.code === 0 && /was not there/.test(r.stdout) && !/NEXT deployment/.test(r.stdout) && chez().length === 3, dit(r));

  poser();
  r = await lancer(["--remove", "A_RETIRER", "--no-local"], { lie: true });
  check("--no-local : l'hébergeur la perd, le .env la garde", r.code === 0 && !chez().some((e) => e.key === "A_RETIRER") && r.local === DEPART, dit(r));

  poser();
  v.fail("DELETE", /\/env\//, 500, { times: 5 });
  r = await lancer(["--remove", "A_RETIRER", "--no-local"], { lie: true });
  check("un refus de l'hébergeur : code 1, la variable est dite en échec, jamais retirée", r.code === 1 && /A_RETIRER/.test(r.stderr) && !/✅ Removed/.test(r.stdout), dit(r));

  console.log("\n── Envoyer : ce qui ne compte qu'au prochain déploiement ──");
  poser();
  r = await lancer(["GARDEE=nouvelle"], { lie: true });
  check("une valeur qui en remplace une chez l'hébergeur : la dernière ligne dit qu'elle compte au prochain déploiement", r.code === 0 && /already had a value/.test(r.stdout) && /NEXT deployment/.test(r.stdout) && chez().filter((e) => e.key === "GARDEE").length === 1, dit(r));
  poser();
  r = await lancer(["NEUVE=1"], { lie: true });
  check("une variable neuve : rien à rappeler", r.code === 0 && !/NEXT deployment/.test(r.stdout) && chez().some((e) => e.key === "NEUVE"), dit(r));
  poser();
  r = await lancer(["GARDEE=locale", "--no-local", "--target=production,preview"], { lie: true });
  check("--no-local --target=production,preview : l'hébergeur prend la valeur, le .env garde la sienne, et le compte rendu ne dit pas « .env »", r.code === 0 && r.local === DEPART && /Pushed 1 env var to \S+ \(production, preview\)/.test(r.stdout), dit(r));
} finally {
  await serveur.close();
}

console.log(`\n${checks - failures}/${checks} verifications`);
process.exitCode = failures ? 1 : 0;
