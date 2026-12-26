#!/usr/bin/env node
// test-stack-settled.mjs - Nothing is created for a project that visibly lives on another stack
// (scripts/stack/settled.mjs, decision of the author, 22/12/2026), both ways:
//   - a project that names no stack and whose site is at another host (its resource manifest, or
//     the link of a host's own tool) is stopped before a creation, with the question to ask and the
//     command that writes the answer; once written, the same creation is no longer stopped;
//   - a new project, a project whose site is at the host resolved, a pinned one, one that mixes
//     providers in writing, and one under a named stack are never stopped;
//   - reading, saving, removing, `use` and `pin` never come through this check;
//   - in an organisation's harness, nothing is ever stopped here.
// Files only: every project and every home folder is made here, no vault, no network.
//
//   node --import ./tests/_no-real-vault.mjs tests/test-stack-settled.mjs

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = join(ROOT, "scripts");
const ORGANISATION = existsSync(join(SCRIPTS, "org-stack.mjs"));
const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${!ok && detail ? ` (${String(detail).slice(0, 600)})` : ""}`);
}

const { CREATES, refuseStray } = await load("stack/settled.mjs");
const { PRESETS, pinProject } = await load("stack/preset.mjs");
const { resolveProvider } = await load("stack/resolve.mjs");

const WORK = mkdtempSync(join(tmpdir(), "hv-stack-settled-"));
const plain = (v) => (typeof v === "string" ? v : v.provider);
const HOST = { perf: plain(PRESETS.perf.modules.host), euro: plain(PRESETS.euro.modules.host) };
const home = join(WORK, "home");
mkdirSync(join(home, ".hypervibe"), { recursive: true });
/** The machine: on the European stack, as after a change of stack. */
const machine = (manifest = PRESETS.euro.modules) => writeFileSync(join(home, ".hypervibe", "stack.json"), JSON.stringify(manifest));
machine();
delete process.env.HYPERVIBE_STACK_ID;
process.env.HYPERVIBE_STACK_HOME = home;

let n = 0;
function project({ recorded, linked = false, linkedApp = null, stack } = {}) {
  const dir = join(WORK, `projet-${(n += 1)}`);
  mkdirSync(join(dir, ".hypervibe"), { recursive: true });
  // A repository of its own, so that no folder above it is ever taken for the project.
  mkdirSync(join(dir, ".git"), { recursive: true });
  writeFileSync(join(dir, "package.json"), "{}");
  if (recorded) writeFileSync(join(dir, ".hypervibe", "resources.json"), JSON.stringify({ resources: [{ kind: "host-app", name: "vitrine", id: "app-1", provider: recorded }] }));
  // In a monorepo, a host's tool leaves its link in the site's own folder.
  const at = linkedApp ? join(dir, "apps", linkedApp) : dir;
  if (linked || linkedApp) {
    mkdirSync(join(at, ".vercel"), { recursive: true });
    writeFileSync(join(at, ".vercel", "project.json"), JSON.stringify({ projectId: "prj_1", orgId: "org_1", projectName: "vitrine" }));
  }
  if (stack) writeFileSync(join(dir, ".hypervibe", "stack.json"), JSON.stringify(stack));
  return dir;
}
const asked = async (projectDir, capability = "db", more = { organisation: false }) => {
  try {
    await refuseStray({ capability, projectDir, ...more });
    return null;
  } catch (e) {
    return e;
  }
};

try {
  console.log("── Un projet qui vit visiblement ailleurs ──");
  const stray = project({ recorded: HOST.perf });
  let e = await asked(stray);
  check("son manifeste nomme un autre hébergeur : arrêté avant toute création (1, stack-unsettled)", e?.code === 1 && e.reason === "stack-unsettled" && e.lives?.join() === HOST.perf && e.resolved === HOST.euro, e?.message);
  check("... le message dit que rien n'a été créé, de demander à la personne et de ne pas répondre pour elle, et donne la commande qui écrit sa réponse", /Nothing was created/.test(e?.message ?? "") && /Ask the person which stack/.test(e?.message ?? "") && /never answer for them/.test(e?.message ?? "") && /pin --project-dir ".*" --as <stack>/.test(e?.message ?? ""), e?.message);
  check("... chaque pile est proposée, celle de son site signalée", e?.stacks?.join() === Object.keys(PRESETS).join() && e.likely?.join() === "perf", JSON.stringify({ stacks: e?.stacks, likely: e?.likely }));
  for (const capability of Object.keys(CREATES)) check(`... la même chose pour ${capability}`, (await asked(stray, capability))?.reason === "stack-unsettled");
  e = await asked(project({ linked: true }));
  check("aucun manifeste, le lien local d'un hébergeur : arrêté aussi, et le message dit d'où il le sait", e?.reason === "stack-unsettled" && /a link in its folder says so/.test(e.message), e?.message);
  for (const app of ["web", "vitrine"]) {
    e = await asked(project({ linkedApp: app }));
    check(`un monorepo dont le lien est dans apps/${app}, demandé depuis la racine : arrêté aussi`, e?.reason === "stack-unsettled" && e.lives?.join() === "vercel", e?.message);
  }
  {
    const mono = project({ linkedApp: "web" });
    e = await asked(join(mono, "apps", "web"));
    check("... demandé depuis le dossier du site : arrêté aussi", e?.reason === "stack-unsettled", e?.message);
    mkdirSync(join(mono, "apps", "autre"), { recursive: true });
    check("... depuis un autre dossier du même dépôt : le lien du site voisin ne dit rien de lui", (await asked(join(mono, "apps", "autre"))) === null);
  }
  machine({});
  e = await asked(project({ recorded: HOST.euro }));
  check("dans l'autre sens (machine sur la pile par défaut, site sur la pile européenne) : arrêté de même", e?.reason === "stack-unsettled" && e.likely?.join() === "euro", e?.message);
  machine();
  check("un projet dont seule l'horloge est écrite : sa base n'est pas choisie, arrêté", (await asked(project({ recorded: HOST.perf, stack: { clock: plain(PRESETS.perf.modules.clock) } })))?.reason === "stack-unsettled");

  console.log("\n── La réponse de la personne, écrite dans le projet ──");
  {
    const pinned = pinProject(stray, { home, as: "perf" });
    const wrote = JSON.parse(readFileSync(join(stray, ".hypervibe", "stack.json"), "utf8"));
    check("pin --as écrit la pile nommée, pas celle de la machine", pinned.written === true && plain(wrote.host) === HOST.perf && plain(wrote.db) === plain(PRESETS.perf.modules.db), JSON.stringify(wrote));
    check("... la création n'est plus arrêtée, et part au bon endroit", (await asked(stray)) === null && resolveProvider("db", { projectDir: stray }).provider === plain(PRESETS.perf.modules.db));
    const moved = project({ recorded: HOST.perf });
    pinProject(moved, { home, as: "euro" });
    check("... la personne peut aussi répondre la pile de la machine : sa réponse vaut, options comprises", (await asked(moved)) === null && resolveProvider("db", { projectDir: moved }).options.preset === "scaleway");
    const half = project({ recorded: HOST.perf, stack: { db: "supabase" } });
    pinProject(half, { home, as: "perf" });
    check("... ce que le projet nommait déjà reste", plain(JSON.parse(readFileSync(join(half, ".hypervibe", "stack.json"), "utf8")).db) === "supabase");
    let bad = null;
    const untouched = project({ recorded: HOST.perf });
    try {
      pinProject(untouched, { home, as: "mars" });
    } catch (x) {
      bad = x;
    }
    check("... une pile inconnue est refusée, rien n'est écrit", /is no stack/.test(bad?.message ?? "") && !existsSync(join(untouched, ".hypervibe", "stack.json")), bad?.message);
    const plainPin = project({ recorded: HOST.perf });
    pinProject(plainPin, { home });
    check("pin sans --as marche toujours sur un tel projet, et écrit ce qu'il résout aujourd'hui", plain(JSON.parse(readFileSync(join(plainPin, ".hypervibe", "stack.json"), "utf8")).host) === HOST.euro);
  }

  console.log("\n── Ce qui n'est jamais arrêté ──");
  check("un projet neuf, sans trace d'hébergeur (ce que fait /bootstrap)", (await asked(project())) === null && (await asked(project(), "host")) === null);
  check("un dossier qui n'est pas encore un projet", (await asked(join(WORK, "pas-encore"))) === null);
  check("un site chez l'hébergeur de la pile", (await asked(project({ recorded: HOST.euro }))) === null);
  check("un site chez l'hébergeur de la pile, et le vieux lien d'un autre resté dans le dossier : le manifeste fait foi", (await asked(project({ recorded: HOST.euro, linked: true }))) === null);
  check("... pareil quand ce vieux lien est dans un dossier de site d'un monorepo", (await asked(project({ recorded: HOST.euro, linkedApp: "web" }))) === null);
  {
    const loose = project();
    mkdirSync(join(loose, "apps"));
    writeFileSync(join(loose, "apps", "note.txt"), "x");
    check("un monorepo sans aucun lien, un simple fichier dans apps/ : rien à dire", (await asked(loose)) === null);
  }
  check("un mélange voulu : l'hébergeur écrit dans le projet, le reste suit la machine", (await asked(project({ recorded: HOST.perf, stack: { host: HOST.perf } }))) === null);
  check("... ou la seule capacité demandée écrite dans le projet", (await asked(project({ recorded: HOST.perf, stack: { db: "supabase" } }))) === null);
  process.env.HYPERVIBE_STACK_HOST = HOST.euro;
  check("un hébergeur imposé par l'environnement", (await asked(project({ recorded: HOST.perf }))) === null);
  delete process.env.HYPERVIBE_STACK_HOST;
  check("un harnais d'organisation : jamais, quel que soit le projet", (await asked(project({ recorded: HOST.perf }), "db", { organisation: true })) === null);

  console.log("\n── Les façades ──");
  const cli = (rel, args, dir) => {
    const r = spawnSync(process.execPath, [join(SCRIPTS, rel), ...args, "--project-dir", dir], { cwd: dir, encoding: "utf8", windowsHide: true, timeout: 60000, env: { ...process.env, HOME: home, USERPROFILE: home } });
    let out = null;
    try {
      out = JSON.parse(r.stdout);
    } catch {
      out = null;
    }
    return { code: r.status, out, raw: `${r.stdout}${r.stderr}` };
  };
  const there = project({ recorded: HOST.perf });
  const CALLS = {
    host: ["host/host.mjs", ["create", "--name", "vitrine"]],
    db: ["db/db.mjs", ["create", "vitrine"]],
    storage: ["storage/storage.mjs", ["create", "vitrine"]],
    clock: ["clock/clock.mjs", ["register", "--project", "vitrine"]],
    ai: ["ai/ai.mjs", ["create-key", "--name", "vitrine", "--cap", "5"]],
    email: ["email/email.mjs", ["project-key", "vitrine"]],
    dns: ["dns/dns.mjs", ["create-zone", "vitrine.fr"]],
  };
  for (const [capability, [rel, args]] of Object.entries(CALLS)) {
    if (!existsSync(join(SCRIPTS, rel))) continue;
    const source = readFileSync(join(SCRIPTS, rel), "utf8");
    // A facade that is an organisation's own does not carry the question at all.
    if (ORGANISATION && !source.includes("settledFor")) continue;
    check(`${capability} : la façade demande avant de créer, et chaque verbe qu'elle garde existe`, source.includes(`await settledFor("${capability}",`) && CREATES[capability].every((v) => source.includes(`"${v}"`)), CREATES[capability].join());
    const r = cli(rel, args, there);
    if (ORGANISATION) {
      check(`${capability} ${args[0]} : dans un harnais d'organisation, jamais arrêté par cette question`, !/stack-unsettled|--as <stack>/.test(r.raw), r.raw);
      continue;
    }
    check(`${capability} ${args[0]} : arrêté, avant d'avoir lu la moindre clé`, r.code === 1 && /Nothing was created/.test(r.out?.error ?? "") && /--as <stack>/.test(r.out.error), r.raw);
  }
  {
    // What reads or removes: whatever it answers here (no key, no network), never this question.
    const reads = [["db/db.mjs", ["inventory"]], ["storage/storage.mjs", ["inventory"]], ["host/host.mjs", ["inventory"]], ["clock/clock.mjs", ["requirements"]]];
    for (const [rel, args] of reads) {
      const r = cli(rel, args, there);
      check(`${rel} ${args[0]} : jamais arrêté par cette question`, !/stack-unsettled|--as <stack>/.test(r.raw), r.raw);
    }
    const used = cli("host/host.mjs", ["use", HOST.perf], there);
    check("use écrit toujours le choix d'un tel projet", used.code === 0 && resolveProvider("host", { projectDir: there }).provider === HOST.perf, used.raw);
    for (const dir of ["delete-project", "save-project"]) {
      const at = join(SCRIPTS, dir);
      if (!existsSync(at)) continue;
      const main = { "delete-project": ["discover-resources.mjs", "execute-deletions.mjs"], "save-project": ["build-snapshot.mjs"] }[dir].filter((f) => existsSync(join(at, f)));
      check(`/${dir} ne passe pas par cette question`, main.every((f) => !/stack\/settled|refuseStray/.test(readFileSync(join(at, f), "utf8"))));
    }
    const never = ["destroy", "unregister", "remove", "revoke", "delete-record", "inventory", "snapshot", "jobs", "archive", "use", "find", "vars"];
    check("aucun verbe qui lit ou qui supprime n'est gardé", Object.values(CREATES).flat().every((v) => !never.includes(v)));
  }
  for (const rel of ["setup-db.mjs", "clock/schedule-route.mjs"]) {
    if (ORGANISATION || !existsSync(join(SCRIPTS, rel))) continue;
    check(`${rel} demande aussi, avant de créer`, /await refuseStray\(\{ capability: "/.test(readFileSync(join(SCRIPTS, rel), "utf8")));
  }
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} vérifications`);
process.exitCode = failures ? 1 : 0;
