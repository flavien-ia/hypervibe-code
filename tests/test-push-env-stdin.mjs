#!/usr/bin/env node
// test-push-env-stdin.mjs - push-env-vars.mjs --stdin: a secret reaches the helper without
// ever sitting in a process argument, and setup-db.mjs uses it for the connection string.
//
// No network. A temporary project linked to nothing: the helper stops after writing the local
// .env (its documented behaviour). A linked one: the helper reaches its site through the host's
// facade, here a fake of the host's API served on the loopback.
//
//   node tests/test-push-env-stdin.mjs

import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HELPER = join(ROOT, "scripts", "push-env-vars.mjs");
const SECRET = "motdepasse-qui-ne-doit-jamais-sortir";
const CONN = `postgres://app:${SECRET}@ep-essai.eu-central-1.aws.neon.tech/app?sslmode=require&channel_binding=require`;

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${detail})`}`);
}

function push(args, input) {
  const dir = mkdtempSync(join(tmpdir(), "hv-push-env-"));
  writeFileSync(join(dir, ".env"), "AUTRE=1\nDATABASE_URL=ancienne\n");
  const r = spawnSync(process.execPath, [HELPER, ...args], { cwd: dir, input, encoding: "utf8" });
  const env = readFileSync(join(dir, ".env"), "utf8");
  rmSync(dir, { recursive: true, force: true });
  return { r, env };
}

console.log("── Une valeur par l'entree standard ──");
{
  const { r, env } = push(["--stdin"], `DATABASE_URL=${CONN}\n`);
  check("exit 0 (projet non relie : ecriture locale seule)", r.status === 0, `exit ${r.status} ${r.stderr}`);
  check("la valeur est dans .env, entiere (?, & et = compris)", env.includes(`DATABASE_URL=${CONN}\n`));
  check("l'ancienne valeur est remplacee, pas doublee", (env.match(/^DATABASE_URL=/gm) || []).length === 1);
  check("les autres variables ne bougent pas", env.includes("AUTRE=1"));
  check("la valeur n'est jamais affichee", !(r.stdout + r.stderr).includes(SECRET));
}

console.log("\n── Arguments et entree standard ensemble, fins de ligne Windows ──");
{
  const { r, env } = push(["--stdin", "PUBLIQUE=oui"], `A=1\r\nB=deux mots\r\n\r\n`);
  check("exit 0", r.status === 0, `exit ${r.status}`);
  check("les trois variables sont ecrites, sans retour chariot", /^A=1$/m.test(env) && /^B=deux mots$/m.test(env) && /^PUBLIQUE=oui$/m.test(env));
}

console.log("\n── Une ligne qui n'est pas KEY=VALUE est refusee sans etre repetee ──");
{
  const { r, env } = push(["--stdin"], `${SECRET}\n`);
  check("exit 1", r.status === 1, `exit ${r.status}`);
  check("le refus ne repete pas la ligne (elle peut etre un morceau de secret)", !(r.stdout + r.stderr).includes(SECRET));
  check(".env n'a pas bouge", env === "AUTRE=1\nDATABASE_URL=ancienne\n");
}
{
  const { r } = push(["--stdin"], "");
  check("entree vide : exit 1, rien a pousser", r.status === 1);
}

console.log("\n── setup-db.mjs ──");
{
  const src = readFileSync(join(ROOT, "scripts", "setup-db.mjs"), "utf8");
  check("la chaine ne passe plus en argument de l'aide", !/\[helper,\s*`DATABASE_URL=/.test(src));
  check("elle passe par l'entree standard", /\[helper,\s*"--stdin"\]/.test(src) && /input:\s*`DATABASE_URL=\$\{state\.connectionUri\}/.test(src));
  const echecs = src.split("fail(").slice(1).map((bloc) => bloc.slice(0, bloc.indexOf(");")));
  check("aucun message d'echec ne contient la chaine", echecs.every((bloc) => !bloc.includes("connectionUri")), "un fail() cite connectionUri");
  check("un coffre verrouille est dit comme tel", /VAULT_LOCKED/.test(src));
  check("la base est creee par la facade, qui l'inscrit au manifeste avec sa residence", /createInFacade\(opened, name, \{ residency: wanted\.id \}\)/.test(src) && !/console\.neon\.tech/.test(src));
}

console.log("\n── --no-local : l'hebergement seul, le .env local ne bouge pas (inventaire, 27/09/2026) ──");
{
  const { r, env } = push(["--stdin", "--no-local"], `STRIPE_SECRET_KEY=sk_live_${SECRET}\n`);
  check("le .env local n'a pas bouge : la cle de test y reste", env === "AUTRE=1\nDATABASE_URL=ancienne\n", env);
  check("sans hebergement relie, rien n'a ete ecrit nulle part : un echec, jamais un succes", r.status === 1 && /Nothing written/.test(r.stderr), `exit ${r.status}`);
  check("la valeur n'est jamais affichee", !(r.stdout + r.stderr).includes(SECRET));
}

console.log("\n── Un projet relie : l'envoi passe par la facade de l'hebergeur (fausse API en boucle locale) ──");
{
  const { fakeVercel, serveFake } = await import("./fixtures/fake-vercel.mjs");
  const TOKEN = "jeton-de-recette-envoi";
  const v = fakeVercel({ token: TOKEN, teams: [{ id: "team_recette", slug: "recette", name: "Recette", plan: "pro" }] });
  const site = v.project({ name: "site-recette", accountId: "team_recette" });
  // An older value of the secret, in development only: it must not move.
  v.env(site.id).push({ id: "env_dev_seul", key: "STRIPE_SECRET_KEY", value: "sk_test_dev", type: "encrypted", target: ["development"], gitBranch: null });
  const server = await serveFake(v);
  const runAsync = (args, { cwd, input, env }) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, args, { cwd, env, windowsHide: true });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.on("close", (status) => resolve({ status, stdout, stderr }));
      child.stdin.end(input ?? "");
    });
  const pushLinked = async (args, input, { projectId = site.id } = {}) => {
    const dir = mkdtempSync(join(tmpdir(), "hv-push-linked-"));
    writeFileSync(join(dir, ".env"), "AUTRE=1\n");
    mkdirSync(join(dir, ".vercel"));
    writeFileSync(join(dir, ".vercel", "project.json"), JSON.stringify({ projectId, orgId: "team_recette" }));
    // The module's recette options: no pause between retries, never the machine's own sign-in. In a
    // machine's manifest of its own: a project's manifest may not carry them (
    // 3.5.0 beta), and a recette is no exception.
    const home = mkdtempSync(join(tmpdir(), "hv-push-home-"));
    mkdirSync(join(home, ".hypervibe"));
    writeFileSync(join(home, ".hypervibe", "stack.json"), JSON.stringify({ host: { provider: "vercel", retryDelays: [0], noLocalCli: true } }));
    const env = { ...process.env, VERCEL_TOKEN: TOKEN, HYPERVIBE_HOST_API: server.url, HYPERVIBE_STACK_HOME: home };
    const r = await runAsync([HELPER, ...args], { cwd: dir, input, env });
    const local = readFileSync(join(dir, ".env"), "utf8");
    rmSync(dir, { recursive: true, force: true });
    return { r, env: local };
  };
  const at = (key) => v.env(site.id).filter((e) => e.key === key);
  try {
    {
      const { r, env } = await pushLinked(["--stdin", "NEXT_PUBLIC_SITE=https://exemple.fr"], `STRIPE_SECRET_KEY=sk_live_${SECRET}\n`);
      const online = at("STRIPE_SECRET_KEY").filter((e) => e.id !== "env_dev_seul");
      check("exit 0", r.status === 0, `exit ${r.status} ${r.stderr.trim().slice(0, 300)}`);
      check("le secret est chez l'hebergeur en production et en preview, comme secret, valeur entiere", online.length === 1 && online[0].type === "sensitive" && online[0].value === `sk_live_${SECRET}` && online[0].target.length === 2 && ["production", "preview"].every((t) => online[0].target.includes(t)), JSON.stringify(online.map((e) => ({ t: e.target, type: e.type }))));
      check("son ancienne entree de developpement n'a pas bouge", at("STRIPE_SECRET_KEY").some((e) => e.id === "env_dev_seul" && e.value === "sk_test_dev" && e.target.join() === "development"));
      const pub = at("NEXT_PUBLIC_SITE");
      check("une variable publique va dans les trois environnements", pub.length === 1 && pub[0].value === "https://exemple.fr" && pub[0].target.length === 3);
      check("le .env local recoit les deux", env.includes(`STRIPE_SECRET_KEY=sk_live_${SECRET}\n`) && env.includes("NEXT_PUBLIC_SITE=https://exemple.fr\n"));
      check("le compte rendu dit ou chaque cle est allee", /STRIPE_SECRET_KEY\s+production:✅\s+preview:✅/.test(r.stdout), r.stdout.trim().slice(0, 300));
      check("... et que l'envoi est passe par l'hebergeur, comme la fenetre de saisie le lit", /^\[host\] Pushing to /m.test(r.stdout));
      check("la valeur n'est jamais affichee", !(r.stdout + r.stderr).includes(SECRET));
    }
    {
      const { r } = await pushLinked(["--stdin", "--target=preview"], "STRIPE_SECRET_KEY=sk_test_preview\n");
      const prod = at("STRIPE_SECRET_KEY").filter((e) => e.target.includes("production"));
      const prev = at("STRIPE_SECRET_KEY").filter((e) => e.target.includes("preview"));
      check("--target=preview : la production garde sa valeur, la preview a la nouvelle", r.status === 0 && prod.length === 1 && prod[0].value === `sk_live_${SECRET}` && prev.length === 1 && prev[0].value === "sk_test_preview", `exit ${r.status}`);
    }
    {
      const { r, env } = await pushLinked(["--stdin", "--no-local"], `WEBHOOK_SECRET=whsec_${SECRET}\n`);
      check("--no-local sur un projet relie : l'hebergeur recoit, le .env local ne bouge pas", r.status === 0 && env === "AUTRE=1\n" && at("WEBHOOK_SECRET").length === 1, `exit ${r.status}`);
    }
    {
      v.fail("POST", /\/env$/, 500, { times: 1 });
      const { r, env } = await pushLinked(["--stdin"], `NOUVELLE_CLE=${SECRET}\n`);
      check("un refus de l'hebergeur : exit 1, la cle est dite en echec", r.status === 1 && /NOUVELLE_CLE/.test(r.stderr) && at("NOUVELLE_CLE").length === 0, `exit ${r.status}`);
      check("... le .env local est tout de meme ecrit (il l'est en premier)", env.includes(`NOUVELLE_CLE=${SECRET}`));
      check("... et la valeur n'est jamais affichee", !(r.stdout + r.stderr).includes(SECRET));
    }
    {
      const before = v.calls.length;
      const { r } = await pushLinked(["--stdin"], "UNE=1\nDEUX=2\nTROIS=3\n", { projectId: "prj_disparu" });
      const envReads = v.calls.slice(before).filter((c) => /prj_disparu\/env$/.test(c.path)).length;
      check("un site relie mais disparu : exit 1, dit clairement", r.status === 1 && /not at .+ any more/.test(r.stderr), r.stderr.trim().slice(0, 300));
      check("... une fois, sans reessayer cle apres cle", envReads <= 2, `${envReads} lectures`);
    }
  } finally {
    await server.close();
  }
}

console.log("\n── Une valeur vide est refusee, et rien n'est ecrit (3.3.2) ──");
{
  // Ce qu'envoie un tube dont une etape a echoue : la ligne part quand meme, vide.
  const a = push(["--stdin"], "CLE=\n");
  check("exit 1", a.r.status === 1, `exit ${a.r.status}`);
  check("le refus nomme la cle", /CLE/.test(a.r.stderr) && /--allow-empty/.test(a.r.stderr));
  check(".env n'a pas bouge", a.env === "AUTRE=1\nDATABASE_URL=ancienne\n", a.env);
  const b = push(["--stdin"], "BONNE=1\nCLE=   \n");
  check("une valeur faite d'espaces aussi, et la bonne ligne voisine n'est pas ecrite non plus", b.r.status === 1 && b.env === "AUTRE=1\nDATABASE_URL=ancienne\n", b.env);
  const c = push(["DATABASE_URL="]);
  check("en argument aussi : l'ancienne valeur reste", c.r.status === 1 && c.env.includes("DATABASE_URL=ancienne"), c.env);
  const d = push(["--stdin", "--allow-empty"], "CLE=\n");
  check("--allow-empty : une valeur vide voulue est ecrite", d.r.status === 0 && /^CLE=$/m.test(d.env), `exit ${d.r.status} ${d.env}`);
}

console.log("\n── Aucun script ne passe un secret en argument de l'aide (3.3.4) ──");
{
  const { existsSync } = await import("node:fs");
  const lanceurs = /spawnSync\(\s*(?:"node"|process\.execPath)\s*,\s*\[([^\]]*)\]/g;
  for (const rel of ["setup-2fa.mjs","setup-auth-admin.mjs","setup-auth-users.mjs","setup-email.mjs","setup-db.mjs","ai/ai-setup.mjs"]) {
    const f = join(ROOT, "scripts", ...rel.split("/"));
    if (!existsSync(f)) continue;
    const src = readFileSync(f, "utf8");
    const appels = [...src.matchAll(lanceurs)].map((m) => m[1]).filter((a) => /helper|push-env-vars/.test(a));
    check(`${rel} : l'aide est lancee`, appels.length > 0);
    check(
      `${rel} : sur l'entree standard, sans valeur en argument`,
      appels.every((a) => a.includes('"--stdin"') && !a.includes("`") && !a.includes("...")),
      appels.join(" | "),
    );
  }
}

console.log("\n── La fenetre masquee passe les valeurs par l'entree standard ──");
{
  const inter = readFileSync(join(ROOT, "scripts", "vault", "interactive.mjs"), "utf8");
  check("collect-env lance l'envoi avec --stdin", /push-env-vars\.mjs"\), "--stdin"\]/.test(inter));
  check("... et lui donne les valeurs en entree, jamais en arguments", /input: pairs\.join\("\\n"\)/.test(inter) && !/args\.push\(\.\.\.pairs\)/.test(inter));
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) {
  console.error(`${failures} ECHEC(S)`);
  process.exit(1);
}
