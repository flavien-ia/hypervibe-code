#!/usr/bin/env node
// test-delete-clock.mjs - What /delete-project reads and removes on the project's clock
// (scripts/delete-project/_clock.mjs), through the clock's module: the project's backup, its
// scheduled routes and its reminders leave with it, and nothing of a neighbour does (rule 6 of
// scripts/clock/contract.mjs).
//
// Until the couture the deletion read the clock's registry file by hand and removed a route by a
// composed name: `a-b` + `c` could remove `a` + `b-c`, and the project's reminders stayed on the
// clock for good, mailing about a credential of a project that no longer existed.
//
// In memory, against the fake Cloudflare of the clock's recette: never a deployment, never the
// vault, never the network.
//
//   node tests/test-delete-clock.mjs

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fakeCloudflareClock, fakeVault, quietGit } from "./fixtures/fake-cloudflare-clock.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const load = (...parts) => import(pathToFileURL(join(ROOT, ...parts)).href);
quietGit();
const clock = await load("scripts", "clock", "providers", "cloudflare-worker", "index.mjs");
const del = await load("scripts", "delete-project", "_clock.mjs");
const jobModules = await load("scripts", "clock", "runtime", "job-modules.mjs");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${detail})` : ""}`);
}

const work = mkdtempSync(join(tmpdir(), "hv-suppr-horloge-"));
const cf = fakeCloudflareClock();
const vault = fakeVault();
const options = { dir: join(work, "hypervibe-jobs"), deploy: cf.deploy, wranglerReady: true, confirmWaitMs: 0, confirmTries: 2, legacyAdminKey: () => null };
clock.configure({
  credential: () => "cle-de-recette",
  keep: vault.keep,
  credentialOf: (secret) => () => (secret.fields ? Object.fromEntries(Object.keys(secret.fields).map((k) => [k, `valeur-${k}`])) : "valeur"),
  options,
  fetchImpl: cf.fetch,
  projectDir: ROOT,
});
const registryOf = () => JSON.parse(/export default\s*([\s\S]*?);?\s*$/.exec(readFileSync(join(options.dir, "jobs.js"), "utf8"))[1]);
const route = (project, task) => ({ project, task, kind: "route", schedule: "0 8 * * *", url: `https://${project}.example/api/cron/${task}` });
const reminder = (project, what) => ({ project, task: `expiry-${what}`, kind: "expiry", schedule: "0 7 * * *", expiresAt: "2027-09-18T10:00:00Z", what });

try {
  await clock.setup({});
  const db = (await jobModules.shippedJobModules()).find((m) => m.capability === "db");
  const backup = (project, id) => ({ project, task: "db-backup", kind: "module", schedule: "0 3 1,15 * *", module: { capability: "db", job: "snapshot", provider: db?.provider, target: { databaseId: id } } });
  // The project being deleted, a neighbour whose name starts the same, and the pair of names a
  // composed name confused.
  for (const job of [route("atelier", "digest"), route("atelier", "hebdo"), route("atelier-plus", "digest"), route("a-b", "c"), route("a", "b-c"), reminder("atelier", "db-connection"), reminder("atelier", "storage-keys"), reminder("atelier-plus", "db-connection")]) {
    await clock.register(job);
  }
  if (db) {
    await clock.register(backup("atelier", "base-atelier"));
    await clock.register(backup("atelier-plus", "base-plus"));
  }
  await clock.putSecret("CRON_SECRET_ATELIER", "secret-de-recette-atelier");
  await clock.putSecret("CRON_SECRET_ATELIER_PLUS", "secret-de-recette-plus");

  console.log("── L'inventaire ──");
  const jobs = await clock.jobs({});
  const inv = del.clockSections(jobs, "Atelier");
  check("les taches planifiees du projet, et pas celles du voisin au nom qui commence pareil", inv.cronJobs.found && inv.cronJobs.jobs.map((j) => j.task).sort().join() === "digest,hebdo" && inv.cronJobs.jobs.every((j) => j.project === "atelier"));
  check("le secret du projet sur l'horloge est nomme", inv.cronJobs.secretName === "CRON_SECRET_ATELIER");
  check("ses rappels d'echeance sont listes (ils restaient sur l'horloge pour toujours)", inv.reminders.found && inv.reminders.jobs.length === 2 && inv.reminders.jobs.every((j) => j.project === "atelier"));
  if (db) check("sa sauvegarde est sa cible, avec la base qu'elle sauvegarde", inv.dbBackup.isTarget === true && inv.dbBackup.entry.databaseId === "base-atelier" && inv.dbBackup.totalTargets === 2 && inv.dbBackup.source === "clock");
  const none = del.clockSections(jobs, "inconnu");
  check("un projet que l'horloge ne connait pas : rien, sans erreur", none.cronJobs.found === false && none.reminders.found === false && none.dbBackup.isTarget === false);
  const legacy = del.clockSections([{ project: null, task: "vieux", kind: "route", schedule: "0 1 * * *", url: "https://atelier.example/api/cron/vieux", secrets: ["CRON_SECRET_ATELIER"] }], "atelier");
  check("une tache inscrite avant que les jobs portent leur projet se retrouve par le secret du projet", legacy.cronJobs.found && legacy.cronJobs.jobs[0].project === null && legacy.cronJobs.jobs[0].task === "vieux");

  // The backup section, from the clock and from the standalone backup worker of versions before 2.5.
  {
    const read = { sections: none };
    const oldWorker = { isTarget: true, entry: { name: "inconnu" }, totalTargets: 1, source: "db-backup-worker" };
    let s = del.backupSection({ error: "no clock", absent: true }, null);
    check("une machine sans horloge ni ancien worker de sauvegarde : un non franc, pas un scan rate", s.isTarget === false && s.error === undefined && s.clockError === undefined, JSON.stringify(s));
    // The corrective 3.4.17, reported in R7c: the same machine, for a project whose manifest records
    // a backup, knows nothing of it: the clock's error stays, never a plain no.
    s = del.backupSection({ error: "no clock", absent: true }, null, { recorded: true });
    check("... sauf quand le manifeste du projet inscrit une sauvegarde : inconnu, l'erreur de l'horloge reste (corrective 3.4.17)", s.isTarget === false && /manifest records a backup/.test(s.clockError ?? "") && /no clock/.test(s.clockError ?? ""), JSON.stringify(s));
    s = del.backupSection({ error: "reseau", absent: false }, null);
    check("une horloge illisible : inconnu, dit dans son propre champ", s.isTarget === false && s.clockError === "reseau" && s.error === undefined, JSON.stringify(s));
    s = del.backupSection(read, { isTarget: false, error: "BACKUP_TARGETS not parseable", source: "db-backup-worker" });
    check("un ancien worker dont le fichier ne se lit pas : dit, et attribue a lui", s.isTarget === false && /parseable/.test(s.error ?? "") && s.source === "db-backup-worker" && s.clockError === undefined, JSON.stringify(s));
    s = del.backupSection(read, oldWorker);
    check("une sauvegarde restee dans l'ancien worker est retrouvee", s.isTarget === true && s.source === "db-backup-worker");
    if (db) check("celle de l'horloge passe avant l'ancien worker", del.backupSection({ sections: inv }, oldWorker).source === "clock");
    s = del.backupSection(read, null);
    check("horloge lue, rien pour ce projet : un non, sans erreur", s.isTarget === false && s.source === "clock" && s.error === undefined && s.clockError === undefined, JSON.stringify(s));
  }

  console.log("\n── La suppression ──");
  const scope = new Set(["db", "db-backup", "cron-jobs"]);
  if (db) {
    const r = await del.removeBackup(clock, inv.dbBackup);
    const snap = registryOf().jobs.find((j) => j.kind === "snapshot");
    check("la sauvegarde du projet quitte l'horloge, celle du voisin reste", r.status === "deleted" && snap.targets.length === 1 && snap.targets[0].name === "atelier-plus", JSON.stringify(r));
    const again = await del.removeBackup(clock, inv.dbBackup);
    check("la retirer deux fois ne casse rien : deja absente", again.status === "deleted" && /already absent/.test(again.note ?? ""));
  }
  let r = await del.removeRoutes(clock, inv.cronJobs, "Atelier");
  let left = registryOf().jobs.filter((j) => j.kind === "ping");
  check("les taches du projet quittent l'horloge, une par une, chacune relue", r.status === "deleted" && r.results.length === 2 && r.results.every((x) => x.confirmed === true) && !left.some((j) => j.project === "atelier"), JSON.stringify(r));
  check("celles du voisin, et la paire `a-b`/`c` et `a`/`b-c`, sont intactes (regle 6)", left.some((j) => j.project === "atelier-plus") && left.some((j) => j.project === "a-b" && j.task === "c") && left.some((j) => j.project === "a" && j.task === "b-c"));
  check("le secret du projet quitte l'horloge une fois sa derniere tache partie, pas celui du voisin", r.secret?.status === "deleted" && !cf.secrets.has("CRON_SECRET_ATELIER") && cf.secrets.has("CRON_SECRET_ATELIER_PLUS"));

  r = await del.removeReminders(clock, inv.reminders, "Atelier", scope);
  let exp = registryOf().jobs.find((j) => j.kind === "expiry")?.targets ?? [];
  check("le rappel de la connexion a la base part avec la base", r.status === "deleted" && r.results.length === 1 && r.results[0].what === "db-connection" && !exp.some((t) => t.name === "atelier" && t.what === "db-connection"), JSON.stringify(r));
  check("le rappel des cles du stockage reste tant que le stockage est garde", exp.some((t) => t.name === "atelier" && t.what === "storage-keys"));
  check("le rappel du voisin est intact", exp.some((t) => t.name === "atelier-plus"));
  // The reminder of the key a backup works with follows the BACKUP, on whichever clock carries it.
  // (The clock of this recette holds no such key and takes no such reminder: the rule is held on
  // its own, with a clock that only records what it is asked.)
  {
    const asked = [];
    const recording = { unregister: async (j) => (asked.push(`${j.project}/${j.task}`), { removed: true }) };
    const section = { jobs: [{ project: "atelier", task: "expiry-db-backup-key", what: "db-backup-key" }, { project: "atelier", task: "expiry-db-connection", what: "db-connection" }] };
    let q = await del.removeReminders(recording, section, "Atelier", new Set(["db", "storage"]));
    check("le rappel de la cle d'une sauvegarde reste tant que la sauvegarde est gardee, la base partirait-elle", q.status === "deleted" && asked.join() === "atelier/expiry-db-connection", `${JSON.stringify(q)} ${asked}`);
    asked.length = 0;
    q = await del.removeReminders(recording, section, "Atelier", new Set(["db-backup"]));
    check("... et part avec elle, la base resterait-elle", q.status === "deleted" && asked.join() === "atelier/expiry-db-backup-key", `${JSON.stringify(q)} ${asked}`);
    asked.length = 0;
    q = await del.removeReminders(recording, { jobs: [{ project: "atelier", task: "expiry-ci-key", what: "ci-key" }] }, "Atelier", new Set(["host"]));
    check("le rappel de la clé de mise en ligne du dépôt part avec le site", q.status === "deleted" && asked.join() === "atelier/expiry-ci-key", `${JSON.stringify(q)} ${asked}`);
    check("chaque rappel suit ce dont il parle : la base, le stockage, la sauvegarde, le site (la clé de mise en ligne du dépôt)", JSON.stringify(del.REMINDER_FOLLOWS) === JSON.stringify({ "db-connection": "db", "storage-keys": "storage", "db-backup-key": "db-backup", "ci-key": "host", "publish-key": "host", "build-key": "host", "email-key": "email-keys" }));
    // Every reminder the clock takes leaves with something: the script's table, or the skill's own
    // gesture for the AI keys, which no category of the script revokes. The account's own key is
    // no project's. An agent's key and a process's wake key: no command makes them any more
    // (24/12/2026), the clock still takes their reminders.
    const { EXPIRY_WHATS } = await import("../scripts/clock/providers/cloudflare-worker/registry.mjs");
    const orphans = EXPIRY_WHATS.filter((w) => !Object.hasOwn(del.REMINDER_FOLLOWS, w) && !["ai-key", "agent-ai-key", "wake-key", "account-key"].includes(w));
    check("aucune sorte de rappel que l'horloge accepte ne survit au projet", orphans.length === 0, orphans.join(", "));
    // The skill tells the person which reminder leaves with what: the same table, never one behind.
    const skill = readFileSync(join(ROOT, "skills", "delete-project", "SKILL.md"), "utf8");
    const unsaid = Object.entries(del.REMINDER_FOLLOWS).filter(([what, cat]) => !skill.includes(`\`${what}\` when \`${cat}\``) || !skill.includes(`what: "${what}"`)).map(([what]) => what);
    check("la skill de suppression nomme chaque sorte de rappel avec ce qu'elle suit, comme le script l'applique", unsaid.length === 0, unsaid.join(", "));
    check("... et retire elle-même le rappel d'une clé d'IA, une fois la clé révoquée", /unregister --project "<project>" --task "<task>"/.test(skill) && /`ai-key`/.test(skill) && /only once .* revoked/.test(skill));
  }
  r = await del.removeReminders(clock, inv.reminders, "Atelier", new Set(["host"]));
  check("sans la base ni le stockage dans la suppression : aucun rappel ne part", r.status === "skipped");
  r = await del.removeReminders(clock, { jobs: inv.reminders.jobs.filter((j) => j.what === "storage-keys") }, "Atelier", new Set(["storage"]));
  exp = registryOf().jobs.find((j) => j.kind === "expiry")?.targets ?? [];
  check("avec le stockage, le rappel de ses cles part aussi", r.status === "deleted" && !exp.some((t) => t.name === "atelier"));

  console.log("\n── Ce qui ne doit pas se perdre en silence ──");
  // A route still on the clock keeps the project's secret alive.
  await clock.register(route("boutique", "digest"));
  await clock.register(route("boutique", "hebdo"));
  await clock.putSecret("CRON_SECRET_BOUTIQUE", "secret-de-recette-boutique");
  const shop = del.clockSections(await clock.jobs({}), "boutique");
  r = await del.removeRoutes(clock, { ...shop.cronJobs, jobs: shop.cronJobs.jobs.filter((j) => j.task === "digest") }, "boutique");
  check("tant qu'une tache du projet reste sur l'horloge, son secret y reste", r.secret?.status === "kept" && cf.secrets.has("CRON_SECRET_BOUTIQUE"), JSON.stringify(r.secret));
  // A clock that cannot be read: nothing is taken for removed.
  cf.unknown = true;
  r = await del.removeRoutes(clock, { ...shop.cronJobs, jobs: shop.cronJobs.jobs.filter((j) => j.task === "hebdo") }, "boutique");
  cf.unknown = false;
  check("une horloge illisible : la tache est dite en echec, le secret garde, rien n'est pris pour fait (regle 4)", r.status === "failed" && r.results[0].status === "failed" && r.secret?.status === "kept" && registryOf().jobs.some((j) => j.project === "boutique" && j.task === "hebdo") && cf.secrets.has("CRON_SECRET_BOUTIQUE"), JSON.stringify(r));
  // A deployment the provider does not show: said, not hidden.
  if (db) {
    await clock.register(backup("boutique", "base-boutique"));
    const withBackup = del.clockSections(await clock.jobs({}), "boutique");
    cf.frozen = true;
    r = await del.removeBackup(clock, withBackup.dbBackup);
    cf.frozen = false;
    check("un retrait que l'horloge ne montre pas encore est dit partiel, jamais fait (regle 7)", r.status === "partial" && r.confirmed === false, JSON.stringify(r));
  }

  console.log("\n── Le planificateur du dépôt (4d-5) ──");
  // A task is an automation of the project's repository, run from its default branch: removed
  // from the folder of a project being deleted, it would go on calling a site that is gone. Against
  // the forge kept in memory, opened and handed to the clock's module in-process (lot 7, 5c).
  const forgeClock = await load("scripts", "clock", "providers", "forge", "index.mjs");
  const { memoryForge } = await load("tests", "fixtures", "forge-memory.mjs");
  const { EXIT } = await load("scripts", "stack", "contract.mjs");
  const repoWorld = (repo) => {
    const root = mkdtempSync(join(work, "depot-"));
    spawnSync("git", ["init", "-q"], { cwd: root, windowsHide: true });
    spawnSync("git", ["remote", "add", "origin", `https://forge.memoire/${repo}.git`], { cwd: root, windowsHide: true });
    const memory = memoryForge({ me: "alice" });
    memory.seed(repo, { secrets: { CRON_SECRET: "x" } });
    const fg = { provider: "memoire", displayName: memory.module.meta.displayName, source: "injected", module: memory.module, projectDir: root, identity: "injected" };
    forgeClock.configure({ options: { forge: fg }, projectDir: root });
    const task = (name) => ({ project: "vitrine", task: name, kind: "route", schedule: "15 8 * * *", url: `https://vitrine.example/api/cron/${name}` });
    return {
      root,
      memory,
      task,
      path: (name) => memory.module.taskPath(name),
      /** How the forge shows a task, in the contract's words. */
      state: async (name) => (await memory.module.task(repo, name))?.state ?? null,
      /** A task registered, then published: its file reaches the default branch. */
      async publish(name) {
        await forgeClock.register(task(name));
        memory.seedTask(repo, name, { text: readFileSync(join(root, memory.module.taskPath(name)), "utf8") });
      },
    };
  };
  {
    const w = repoWorld("org/vitrine");
    await w.publish("rapport");
    await w.publish("relance");
    await forgeClock.register(w.task("brouillon"));
    const sections = del.clockSections(del.projectJobs(await forgeClock.jobs({}), await forgeClock.jobs({ project: "vitrine" })), "vitrine");
    check("les tâches du dépôt sont celles du projet, publiées ou non, et son secret est celui du dépôt", sections.cronJobs.found && sections.cronJobs.jobs.map((j) => j.task).sort().join() === "brouillon,rapport,relance" && sections.cronJobs.secretName === "CRON_SECRET", JSON.stringify(sections.cronJobs));
    const r = await del.removeRoutes(forgeClock, sections.cronJobs, "vitrine");
    const by = (t) => r.results.find((x) => x.task === t);
    check(
      "une tâche publiée est mise en pause là où elle tourne, relue : un projet supprimé ne publie plus son retrait",
      by("rapport")?.status === "paused" && by("relance")?.status === "paused" && (await w.state("rapport")) === "paused" && (await w.state("relance")) === "paused",
      JSON.stringify(r.results),
    );
    check("... son automatisme est nommé : il part avec le dépôt", by("rapport")?.file === w.path("rapport"), JSON.stringify(by("rapport")));
    check("une tâche jamais publiée quitte le dossier, sans pause à faire", by("brouillon")?.status === "deleted" && !existsSync(join(w.root, w.path("brouillon"))), JSON.stringify(by("brouillon")));
    check("le secret du dépôt est gardé, et la fiche de l'horloge dit pourquoi", r.secret?.status === "kept" && r.secret.name === "CRON_SECRET" && /SETUP\.md#secret$/.test(r.secret.procedure ?? ""), JSON.stringify(r.secret));
    check("rien en échec : la suppression est faite", r.status === "deleted", r.status);
  }
  {
    const w = repoWorld("org/vitrine");
    await w.publish("rapport");
    const sections = del.clockSections(await forgeClock.jobs({}), "vitrine");
    w.memory.state.lostWrites = true;
    let r = await del.removeRoutes(forgeClock, sections.cronJobs, "vitrine");
    check("une pause que la forge ne montre pas : la tâche est dite en échec, elle tourne encore", r.status === "failed" && r.results[0].status === "failed" && /still runs/.test(r.results[0].error ?? ""), JSON.stringify(r));
    w.memory.state.lostWrites = false;
    r = await del.removeRoutes({ ...forgeClock, pause: undefined }, sections.cronJobs, "vitrine");
    check("une horloge qui ne sait pas mettre en pause : dit, jamais pris pour un retrait", r.results[0].status === "failed" && /cannot pause/.test(r.results[0].error ?? ""), JSON.stringify(r.results));
  }
  {
    const w = repoWorld("org/site-vitrine");
    await w.publish("rapport");
    const all = await forgeClock.jobs({});
    const jobs = del.projectJobs(all, await forgeClock.jobs({ project: "vitrine" }));
    check("un dépôt d'un autre nom que le projet : ses tâches sont celles du projet, demandées par son nom", del.clockSections(jobs, "vitrine").cronJobs.found && del.clockSections(all, "vitrine").cronJobs.found === false);
    check("... et le nom du dépôt n'est jamais pris pour un autre projet", jobs.length === 1 && jobs.every((j) => j.project === "vitrine"), JSON.stringify(jobs.map((j) => j.project)));
  }
  {
    // A neighbour whose task bears the same name: asked by this project's name, its task comes
    // back with the same name, under another project.
    await clock.register(route("jumeau", "digest"));
    const all = await clock.jobs({});
    const own = await clock.jobs({ project: "jumeau" });
    check(
      "sur une horloge partagée, la liste reste entière : les voisins s'y lisent, même ceux dont une tâche porte le même nom",
      del.projectJobs(all, own) === all && all.length > own.length && all.some((j) => j.project === "atelier-plus" && j.task === "digest"),
      `${all.length}/${own.length}`,
    );
  }
  check("une horloge que le manifeste du projet choisit, illisible, est une inconnue (règle 4)", del.clockAbsent(EXIT.NOT_CONFIGURED, { chosenByProject: true }) === false);
  check("... une horloge que ce poste n'a pas, sans choix du projet : un non franc", del.clockAbsent(EXIT.NOT_CONFIGURED, { chosenByProject: false }) === true);
  check("... une autre erreur n'est jamais une absence", del.clockAbsent(EXIT.ERROR, { chosenByProject: false }) === false);
  // The inventory script runs against the real services: what wires these rules in is read in
  // its text.
  {
    const discover = readFileSync(join(ROOT, "scripts", "delete-project", "discover-resources.mjs"), "utf8");
    check("l'inventaire lit l'horloge entière, puis par le nom du projet", /projectJobs\(await clockSt\.module\.jobs\(\{\}\), await clockSt\.module\.jobs\(\{ project: PROJECT_LOWER \}\)\)/.test(discover));
    check(
      "... et une horloge que le projet a choisie n'y est jamais prise pour absente, qu'elle ne s'ouvre ou ne se lise pas",
      (discover.match(/clockAbsent\([^\n]*\{ chosenByProject: CLOCK_CHOSEN \}\)/g) ?? []).length === 2 && /resolveProvider\("clock", \{ projectDir: PROJECT_DIR \}\)\.source === "project"/.test(discover),
    );
    // The skill says every status a scheduled task's removal can end in.
    const skill = readFileSync(join(ROOT, "skills", "delete-project", "SKILL.md"), "utf8");
    const bullet = skill.split("\n").find((l) => l.startsWith("- `cron-jobs`:")) ?? "";
    check("la skill de suppression dit chaque issue du retrait d'une tâche, la pause comprise", ["`deleted`", "`failed`", "`paused`"].every((s) => bullet.includes(s)), bullet.slice(0, 200));
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) process.exit(1);
