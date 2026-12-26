#!/usr/bin/env node
// test-clock-forge.mjs - The forge's scheduler as a clock (scripts/clock/providers/forge), behind
// the clock's contract. The clock opens the project's forge itself, through the forge's facade, as
// it does on a machine: its GitHub module, against the stand-in of the forge's command line as the
// module uses it (fixtures/fake-github.mjs); and, to hold that it follows the project's own forge,
// the forge kept in memory (fixtures/forge-memory.mjs). This recette starts nothing at any forge,
// signs in nowhere, pushes nothing.
//
// What it holds, rule by rule of scripts/clock/contract.mjs: a task is said registered only once
// the forge shows it on the default branch (7); a forge that could not be read is never taken for
// an empty clock (4); a job is found by its project and its task (6); a failure has someone to go
// to (9); the secret never comes back in an answer (2); a task's file that someone changed by hand
// is never replaced; the clock holds a task to the scheduler of the PROJECT's forge, and reads the
// right to write an automation before it writes one (C11); a visibility the forge does not say is
// said unknown (C19).

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFakeState } from "./fixtures/fake-state.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const load = (...parts) => import(pathToFileURL(join(ROOT, ...parts)).href);
const WORK = mkdtempSync(join(tmpdir(), "hv-horloge-forge-"));
// The forge the clock opens: the stand-in of its command line, and no stack of this machine's.
process.env.HYPERVIBE_GH_BIN = join(HERE, "fixtures", "fake-github.mjs");
process.env.HYPERVIBE_FORGE_POLL_MS = "0";
process.env.HYPERVIBE_STACK_HOME = join(WORK, "home");
for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "HV_GITHUB_TOKEN", "HV_GITHUB_ACCOUNT", "HYPERVIBE_STACK_FORGE", "HYPERVIBE_STACK_CLOCK"]) delete process.env[name];

const mod = await load("scripts", "clock", "providers", "forge", "index.mjs");
const github = await load("scripts", "forge", "providers", "github", "index.mjs");
const { markShipped, untouchedShipped } = await load("scripts", "forge", "contract.mjs");
const { memoryForge } = await load("tests", "fixtures", "forge-memory.mjs");
const facade = await load("scripts", "clock", "clock.mjs");
const contract = await load("scripts", "clock", "contract.mjs");
const { EXIT } = await load("scripts", "stack", "contract.mjs");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).slice(0, 400)})` : ""}`);
}
const SAID = [];
const said = (r) => (SAID.push(JSON.stringify(r ?? null)), r);
async function attempt(fn) {
  try {
    return { result: said(await fn()) };
  } catch (e) {
    said({ error: e.message });
    return { error: e };
  }
}
const show = (r) => JSON.stringify(r.result ?? `${r.error?.message} [${r.error?.code}]`);

const SECRET = "valeur-du-secret-du-projet-de-recette";
let n = 0;
const git = (cwd, ...a) => spawnSync("git", ["-c", "core.hooksPath=/dev/null", ...a], { cwd, encoding: "utf8", windowsHide: true });

/** A project's folder, pushing to its repository at the forge the stand-in plays. `w.at` bends the
 *  forge the way a recette needs it, in the words of the GitHub module's stand-in. */
function world({ repo = "org/vitrine", isPrivate = true, defaultBranch = "main", options = {} } = {}) {
  n += 1;
  const root = join(WORK, `projet-${n}`);
  mkdirSync(root, { recursive: true });
  git(root, "init", "-q");
  git(root, "remote", "add", "origin", `https://github.com/${repo}.git`);
  const stateFile = join(WORK, `github-${n}.json`);
  const read = () => readFakeState(stateFile);
  const write = (s) => writeFileSync(stateFile, JSON.stringify(s));
  const edit = (fn) => {
    const s = read();
    fn(s, s.repos[repo]);
    write(s);
  };
  write({
    me: "alice",
    scopes: "repo, workflow",
    repos: {
      [repo]: { private: isPrivate, default_branch: defaultBranch, archived: false, branches: { [defaultBranch]: ["c0"] }, tags: {}, files: { [defaultBranch]: {} }, variables: {}, secrets: { CRON_SECRET: "(scellé)" }, collaborators: {}, invitations: [], pulls: [], workflows: {}, runs: [], protection: {} },
    },
  });
  let runId = 5000;
  const at = {
    set ready(v) {
      edit((s) => (s.me = v ? "alice" : null));
    },
    // A forge whose repository cannot be read, its sign-in still answered.
    set readable(v) {
      edit((s) => (s.fail = v ? {} : { [`GET repos/${repo}`]: 500 }));
    },
    // A forge that answers nothing at all, not even who is signed in.
    set down(v) {
      edit((s) => (s.fail = v ? { "GET user": 502 } : {}));
    },
    set repo(v) {
      git(root, "remote", "remove", "origin");
      if (v) git(root, "remote", "add", "origin", `https://github.com/${v}.git`);
    },
    // The forge accepts a pause and keeps the state it had.
    set frozen(v) {
      edit((s) => (s.lost = v ? [`PUT repos/${repo}/actions/workflows`] : []));
    },
    set conclusion(v) {
      edit((s) => (s.conclusion = v));
    },
    set reason(v) {
      edit((s) => (s.failedLog = v ? `call\tCall the route\t2026-10-09T08:00:00Z ##[error]${v}\ncall\tCall the route\t2026-10-09T08:00:01Z ##[error]Process completed with exit code 1.\n` : undefined));
    },
    set secretsReadable(v) {
      edit((s) => (s.fail = v ? {} : { "secret list": 500 }));
    },
    set scopes(v) {
      edit((s) => (s.scopes = v));
    },
    states: {
      set: (file, state) => edit((s, r) => ((r.workflows[file] ??= { state: "active" }).state = state)),
      delete: (file) => edit((s, r) => r.workflows[file] && (r.workflows[file].state = "active")),
      clear: () => edit((s, r) => Object.values(r.workflows).forEach((w) => (w.state = "active"))),
    },
    // When the forge first saw an automation, and last saw it change: the moment it was published,
    // unless a recette says otherwise (`null`: a forge that does not say).
    dates: {
      set: (file, d) =>
        edit((s, r) => {
          const w = (r.workflows[file] ??= { state: "active" });
          w.createdAt = d?.createdAt ?? null;
          w.updatedAt = d?.updatedAt ?? null;
        }),
      delete: (file) =>
        edit((s, r) => {
          const w = r.workflows[file];
          if (w) w.createdAt = w.updatedAt = s.publishedAt ?? null;
        }),
    },
    // The runs the forge started by itself on a task's schedule, newest first.
    runs: {
      set: (file, list) =>
        edit((s, r) => {
          r.runs = r.runs.filter((x) => !(x.workflow === file && x.event === "schedule"));
          for (const x of [...list].reverse()) r.runs.push({ id: (runId += 1), workflow: file, event: "schedule", status: x.ok === null ? "in_progress" : "completed", conclusion: x.ok === null ? null : x.ok ? "success" : "failure", head_sha: "c0", head_branch: defaultBranch, run_attempt: 1, created_at: x.at, run_started_at: x.at });
        }),
    },
    secrets: { clear: () => edit((s, r) => (r.secrets = {})) },
    /** What was put as the repository's secrets: names and lengths, never a value shown. */
    get puts() {
      return Object.entries(read().repos[repo].secretValues ?? {}).map(([name, value]) => ({ name, length: String(value).length }));
    },
    /** The tasks started by hand, by their file. */
    get dispatches() {
      return read().repos[repo].runs.filter((x) => x.event === "workflow_dispatch").map((x) => x.workflow);
    },
  };
  const w = {
    root,
    at,
    stateFile,
    options: { ...options },
    /** The folder's task files reach the default branch: what a publication does. */
    publish() {
      edit((s, r) => {
        s.publishedAt = new Date().toISOString();
        const dir = join(root, ".github", "workflows");
        const here = existsSync(dir) ? readdirSync(dir) : [];
        const files = r.files[defaultBranch];
        for (const path of Object.keys(files)) if (github.taskOf(path) && !here.includes(path.split("/").pop())) delete files[path];
        for (const name of here) {
          files[`.github/workflows/${name}`] = { content: readFileSync(join(dir, name), "utf8"), sha: `p${n}-${name}` };
          const known = r.workflows[name];
          if (!known) r.workflows[name] = { state: "active", createdAt: s.publishedAt, updatedAt: s.publishedAt };
          else if (known.createdAt === undefined) Object.assign(known, { createdAt: s.publishedAt, updatedAt: s.publishedAt });
        }
      });
    },
    file: (task) => join(root, ".github", "workflows", `cron-${task}.yml`),
    text: (task) => (existsSync(w.file(task)) ? readFileSync(w.file(task), "utf8") : null),
  };
  use(w);
  return w;
}
const use = (w, patch = {}) => {
  process.env.FAKE_GITHUB_STATE = w.stateFile;
  mod.configure({ options: { ...w.options, ...patch }, projectDir: w.root });
};
const route = (task, schedule = "15 8 * * *", extra = {}) => ({ project: "vitrine", task, kind: "route", schedule, url: `https://vitrine.example/api/cron/${task}`, ...extra });
// An automation as the skills of an earlier version wrote it, by hand.
const EARLIER = ["name: Cron - hebdo", "", "on:", "  schedule:", '    - cron: "30 6 * * 1"', "  workflow_dispatch:", "", "jobs:", "  trigger:", "    runs-on: ubuntu-latest", "    steps:", "      - run: |", '          curl -fsSL -X POST "https://vitrine.example/api/cron/hebdo"', ""].join("\n");
try {
  // ── What the clock says of itself ──────────────────────────────────────────
  console.log("── Ce que l'horloge dit d'elle-meme ──");
  {
    const w = world();
    w.at.ready = false;
    let r = await attempt(() => mod.status());
    check("la forge pas connectee : pas connectee, et la section de la fiche qui dit quoi faire", r.result?.connected === false && r.result?.reason === "no-key" && /SETUP\.md#forge$/.test(r.result?.procedure ?? ""), show(r));
    r = await attempt(() => mod.register(route("digest")));
    check("... et rien ne s'inscrit : 7, rien n'est ecrit dans le projet", r.error?.code === EXIT.NOT_CONFIGURED && /SETUP\.md#forge$/.test(r.error?.procedure ?? "") && w.text("digest") === null, show(r));
    w.at.ready = true;
    w.at.repo = null;
    r = await attempt(() => mod.status());
    check("un dossier sans depot a la forge : absente, avec sa fiche, et pourquoi dans les mots de la forge", r.result?.state === "absent" && r.result?.reason === "absent" && /SETUP\.md#repository$/.test(r.result?.procedure ?? "") && /pushes to no repository/.test(r.result?.detail ?? ""), show(r));
    r = await attempt(() => mod.register(route("digest")));
    check("... 7 a l'inscription, rien n'est ecrit", r.error?.code === EXIT.NOT_CONFIGURED && r.error?.reason === "absent" && w.text("digest") === null, show(r));
    w.at.repo = "org/vitrine";
    w.at.readable = false;
    r = await attempt(() => mod.status());
    check("une forge illisible : etat inconnu, jamais absente (regle 4)", r.result?.state === "unknown" && r.result?.reason === "unreachable" && r.result?.procedure === undefined, show(r));
    w.at.readable = true;
    r = await attempt(() => mod.status());
    check("en place : le depot du projet est l'horloge, a niveau, et un echec a quelqu'un a prevenir (regle 9)", r.result?.connected === true && r.result?.state === "deployed" && r.result?.account === "org/vitrine" && r.result?.upToDate === true && r.result?.alert === "set" && typeof r.result?.notifies === "string" && r.result?.private === true, show(r));
    r = await attempt(() => mod.setup({ dryRun: true }));
    const real2 = await attempt(() => mod.setup({}));
    check("il n'y a rien a mettre en place : l'horloge existe des que le depot existe", r.result?.state === "existing" && real2.result?.state === "existing" && real2.result?.deployed === true && readdirSync(w.root).filter((f) => f !== ".git").length === 0, show(r));
    r = await attempt(() => mod.setup({ alert: { recipient: "moi@exemple.fr", senderEmail: "moi@exemple.fr" } }));
    check("une adresse d'alerte ne se regle pas ici : 6, avec la fiche qui dit qui la forge previent", r.error?.code === EXIT.UNSUPPORTED && /SETUP\.md#alerts$/.test(r.error?.procedure ?? ""), show(r));
    const lim = await mod.limits();
    check("ses plafonds sont ceux que dit la forge : cinq minutes, des retards, des minutes comptees, dates et sources", lim.model === "triggers" && lim.minIntervalSeconds === 300 && typeof lim.delays === "string" && typeof lim.monthly === "string" && /^\d{4}-\d{2}-\d{2}$/.test(lim.checked) && lim.sources.length > 0 && lim.triggers.perJob === true);
    check("ce dont elle est faite chez un fournisseur : rien a elle, les automatismes sont ceux du projet", mod.ownResources().length === 0);
  }

  // ── Registering: written, then published, then registered ─────────────────
  console.log("\n── Inscrire : ecrite, puis publiee, puis inscrite (regle 7) ──");
  {
    const w = world();
    let r = await attempt(() => mod.register(route("digest"), { dryRun: true }));
    check("a blanc : rien n'est ecrit dans le projet", r.result?.dryRun === true && r.result?.registered === false && w.text("digest") === null && r.result?.file === ".github/workflows/cron-digest.yml", show(r));
    check("... et dit deja qui sera prevenu d'un echec, et ce que la tache coute sur un depot prive", r.result?.alert === "set" && typeof r.result?.notifies === "string" && r.result?.minutesPerMonth === 30 && r.result?.sleepsWhenIdle === undefined, show(r));

    r = await attempt(() => mod.register(route("digest")));
    const written = w.text("digest");
    check("pour de vrai : l'automatisme est ecrit dans le projet, marque du harnais", written !== null && untouchedShipped(written) && github.readTask(written)?.schedule === "15 8 * * *" && github.readTask(written)?.url === "https://vitrine.example/api/cron/digest", show(r));
    check("... mais la tache n'est PAS dite inscrite : la forge ne la fait tourner que depuis la branche par defaut", r.result?.registered === false && r.result?.confirmed === false && r.result?.pending === "publication" && /default branch \(main\)/.test(r.result?.reason ?? "") && r.result?.written === true, show(r));
    let listed = await attempt(() => mod.jobs({ project: "vitrine" }));
    check("la liste le dit aussi : ecrite ici, pas confirmee, avec la raison", listed.result?.length === 1 && listed.result[0].task === "digest" && listed.result[0].confirmed === false && listed.result[0].pending === "publication" && /not on the repository's default branch yet/.test(listed.result[0].why ?? ""), show(listed));
    r = await attempt(() => mod.trigger({ project: "vitrine", task: "digest" }));
    check("une tache pas encore publiee ne se lance pas : 4, avec la raison", r.error?.code === EXIT.NOT_FOUND && r.error?.reason === "not-published" && w.at.dispatches.length === 0, show(r));

    w.publish();
    r = await attempt(() => mod.register(route("digest")));
    check("une fois publiee, la meme inscription la dit inscrite, relue a la forge, sans rien reecrire", r.result?.registered === true && r.result?.confirmed === true && r.result?.unchanged === true && r.result?.enabled === true && w.text("digest") === written, show(r));
    listed = await attempt(() => mod.jobs({ project: "vitrine" }));
    const job = listed.result?.[0];
    check("la liste la montre telle que la forge la fait tourner : projet, tache, horaire, adresse, confirmee", listed.result?.length === 1 && job.project === "vitrine" && job.task === "digest" && job.kind === "route" && job.schedule === "15 8 * * *" && job.url === "https://vitrine.example/api/cron/digest" && job.confirmed === true && job.enabled === true && job.pending === undefined, show(listed));
    check("... avec le NOM du secret qu'elle lit, jamais sa valeur", JSON.stringify(job.secrets) === '["CRON_SECRET"]');

    // A schedule changes: written here, the forge still runs the old one until published.
    r = await attempt(() => mod.register(route("digest", "45 9 * * 1-5")));
    check("changer l'horaire remplace l'automatisme que le harnais avait ecrit, et attend sa publication", r.result?.registered === false && r.result?.replaced === true && r.result?.pending === "publication" && github.readTask(w.text("digest"))?.schedule === "45 9 * * 1-5", show(r));
    listed = await attempt(() => mod.jobs({ project: "vitrine" }));
    check("... d'ici la, la liste montre l'horaire que la forge fait VRAIMENT tourner, et qu'un changement attend", listed.result?.[0]?.schedule === "15 8 * * *" && listed.result?.[0]?.confirmed === true && listed.result?.[0]?.pending === "changed", show(listed));
    w.publish();
    listed = await attempt(() => mod.jobs({ project: "vitrine" }));
    check("... puis le nouvel horaire, une fois publie", listed.result?.[0]?.schedule === "45 9 * * 1-5" && listed.result?.[0]?.pending === undefined);

    // A timezone.
    r = await attempt(() => mod.register(route("matin", "0 9 * * *", { timezone: "Europe/Paris" })));
    w.publish();
    listed = await attempt(() => mod.jobs({}));
    check("un fuseau se nomme : il est ecrit avec l'horaire, et relu", /timezone: "Europe\/Paris"/.test(w.text("matin") ?? "") && listed.result?.find((j) => j.task === "matin")?.timezone === "Europe/Paris", show(listed));
    check("sans nom de projet, les jobs portent celui du depot", listed.result?.every((j) => j.project === "vitrine"));

    // What the clock refuses before anything is written.
    r = await attempt(() => mod.register(route("souvent", "*/2 * * * *")));
    check("un pas de moins de cinq minutes : 6, avec la fiche, rien n'est ecrit", r.error?.code === EXIT.UNSUPPORTED && /SETUP\.md#interval$/.test(r.error?.procedure ?? "") && r.error?.minIntervalSeconds === 300 && w.text("souvent") === null, show(r));
    r = await attempt(() => mod.register(route("liste", "0,3 * * * *")));
    check("... y compris cache dans une liste de minutes", r.error?.code === EXIT.UNSUPPORTED && w.text("liste") === null, show(r));
    r = await attempt(() => mod.register(route("cinq", "*/5 * * * *"), { dryRun: true }));
    check("cinq minutes tout juste passent, et la reponse dit ce que cela compte", r.result?.dryRun === true && r.result?.minutesPerMonth === 8766, show(r));
    r = await attempt(() => mod.register(route("hebdo", "0 8 * * MON")));
    check("une planification que l'horloge ne sait pas lire : refusee, rien n'est ecrit", r.error?.code === EXIT.ERROR && w.text("hebdo") === null, show(r));
    r = await attempt(() => mod.register({ project: "vitrine", task: "db-backup", kind: "module", schedule: "0 3 1,15 * *", module: { capability: "db", job: "snapshot", target: { databaseId: "x" } } }));
    const exp = await attempt(() => mod.register({ project: "vitrine", task: "rappel", kind: "expiry", schedule: "0 7 * * *", expiresAt: "2027-01-01T00:00:00Z", what: "db-connection" }));
    check("une sauvegarde ou un rappel ne se confient pas a cette horloge : 6, avec la fiche", r.error?.code === EXIT.UNSUPPORTED && exp.error?.code === EXIT.UNSUPPORTED && /SETUP\.md#jobs$/.test(r.error?.procedure ?? ""), show(r));
  }

  // ── An automation that is someone's ────────────────────────────────────────
  console.log("\n── Un automatisme ecrit ou retouche a la main ──");
  {
    const w = world();
    mkdirSync(dirname(w.file("hebdo")), { recursive: true });
    writeFileSync(w.file("hebdo"), EARLIER);
    w.publish();
    let listed = await attempt(() => mod.jobs({ project: "vitrine" }));
    check("l'automatisme d'une version d'avant est lu : son horaire, son adresse, confirme", listed.result?.length === 1 && listed.result[0].task === "hebdo" && listed.result[0].schedule === "30 6 * * 1" && listed.result[0].url === "https://vitrine.example/api/cron/hebdo" && listed.result[0].confirmed === true, show(listed));
    let r = await attempt(() => mod.register(route("hebdo", "0 7 * * 1")));
    check("... mais jamais remplace : le harnais ne recrit pas ce qu'il n'a pas ecrit", r.error?.code === EXIT.ERROR && r.error?.reason === "edited" && w.text("hebdo") === EARLIER, show(r));
    r = await attempt(() => mod.register(route("hebdo", "0 7 * * 1"), { dryRun: true }));
    check("... et l'essai a blanc le dit deja", r.error?.reason === "edited");
    await mod.register(route("digest"));
    const mine = w.text("digest");
    writeFileSync(w.file("digest"), mine.replace("15 8 * * *", "20 8 * * *"));
    r = await attempt(() => mod.register(route("digest", "0 10 * * *")));
    check("un automatisme du harnais retouche a la main devient celui de la personne : plus jamais remplace", r.error?.reason === "edited" && /20 8 \* \* \*/.test(w.text("digest")), show(r));
    r = await attempt(() => mod.trigger({ project: "vitrine", task: "hebdo" }));
    check("un automatisme d'avant se lance a la main s'il le prevoit", r.result?.started === true && w.at.dispatches.at(-1) === "cron-hebdo.yml", show(r));
    writeFileSync(w.file("muet"), EARLIER.replace("  workflow_dispatch:\n", "").replaceAll("hebdo", "muet"));
    w.publish();
    r = await attempt(() => mod.trigger({ project: "vitrine", task: "muet" }));
    check("... et sinon : 6, avec la fiche, rien n'est lance", r.error?.code === EXIT.UNSUPPORTED && /SETUP\.md#trigger$/.test(r.error?.procedure ?? "") && w.at.dispatches.at(-1) !== "cron-muet.yml", show(r));
  }

  // ── Removing, pausing, running ─────────────────────────────────────────────
  console.log("\n── Retirer, mettre en pause, lancer ──");
  {
    const w = world();
    await mod.register(route("digest"));
    await mod.register(route("nuit", "40 2 * * *"));
    w.publish();
    let r = await attempt(() => mod.unregister({ project: "vitrine", task: "digest" }));
    check("retirer une tache retire son automatisme du projet, et dit qu'elle tourne encore jusqu'a la publication", r.result?.removed === true && r.result?.confirmed === false && r.result?.pending === "publication" && w.text("digest") === null && w.text("nuit") !== null, show(r));
    let listed = await attempt(() => mod.jobs({ project: "vitrine" }));
    check("... la liste la montre toujours en marche, et son retrait en attente", listed.result?.find((j) => j.task === "digest")?.confirmed === true && listed.result?.find((j) => j.task === "digest")?.pending === "removed", show(listed));
    w.publish();
    listed = await attempt(() => mod.jobs({ project: "vitrine" }));
    r = await attempt(() => mod.unregister({ project: "vitrine", task: "digest" }));
    check("une fois le retrait publie : elle n'y est plus, et la retirer encore le dit sans rien faire", listed.result?.map((j) => j.task).join() === "nuit" && r.result?.removed === false, show(r));
    await mod.register(route("essai"));
    r = await attempt(() => mod.unregister({ project: "vitrine", task: "essai" }));
    check("une tache jamais publiee se retire d'un coup, confirmee", r.result?.removed === true && r.result?.confirmed === true && w.text("essai") === null, show(r));

    r = await attempt(() => mod.pause({ project: "vitrine", task: "nuit" }));
    listed = await attempt(() => mod.jobs({ project: "vitrine" }));
    check("une tache se met en pause a la forge, et se relit en pause, avec la raison", r.result?.enabled === false && r.result?.confirmed === true && listed.result?.[0]?.enabled === false && /paused/.test(listed.result?.[0]?.why ?? "") && w.text("nuit") !== null, show(r));
    r = await attempt(() => mod.resume({ project: "vitrine", task: "nuit" }));
    check("et reprend", r.result?.enabled === true && r.result?.confirmed === true);
    w.at.frozen = true;
    r = await attempt(() => mod.pause({ project: "vitrine", task: "nuit" }));
    w.at.frozen = false;
    check("une pause que la forge ne montre pas n'est pas une pause : elle est relue, jamais supposee (regle 7)", r.result?.enabled === true && r.result?.confirmed === false, show(r));
    w.at.states.set("cron-nuit.yml", "disabled_inactivity");
    listed = await attempt(() => mod.jobs({ project: "vitrine" }));
    const again = await attempt(() => mod.register(route("nuit", "40 2 * * *")));
    check("une tache que la forge a endormie est dite endormie, jamais en marche", listed.result?.[0]?.enabled === false && /60 days/.test(listed.result?.[0]?.why ?? "") && again.result?.registered === true && again.result?.enabled === false && /60 days/.test(again.result?.why ?? ""), show(again));
    w.at.states.set("cron-nuit.yml", "active");
    r = await attempt(() => mod.pause({ project: "vitrine", task: "inconnue" }));
    check("mettre en pause ce que l'horloge ne porte pas : 4", r.error?.code === EXIT.NOT_FOUND, show(r));

    r = await attempt(() => mod.trigger({ project: "vitrine", task: "nuit" }));
    const startedRun = readFakeState(w.stateFile).repos["org/vitrine"].runs.filter((x) => x.event === "workflow_dispatch").at(-1);
    check("un lancement a la main est suivi jusqu'au bout : la reponse dit comment l'appel du site s'est passe (regle 11)", r.result?.started === true && r.result?.ok === true && r.result?.conclusion === "success" && w.at.dispatches.at(-1) === "cron-nuit.yml", show(r));
    check("... et c'est CE passage qui est suivi, par l'identifiant que la forge rend (C8)", typeof startedRun?.id === "number" && r.result?.page?.endsWith(`/runs/${startedRun.id}`), show(r));
    w.at.conclusion = "failure";
    w.at.reason = "The site answered HTTP 401 on /api/cron/nuit.";
    r = await attempt(() => mod.trigger({ project: "vitrine", task: "nuit" }));
    check("... et un echec avec ses propres mots", r.result?.started === true && r.result?.ok === false && /HTTP 401/.test(r.result?.reason ?? ""), show(r));
    const lg = await mod.logs({ job: { project: "vitrine", task: "nuit" } });
    check("ou lire ce qu'un passage a ecrit : la fiche, et la page que donne la forge", /SETUP\.md#logs$/.test(lg.procedure) && /cron-nuit\.yml$/.test(lg.page ?? "") && lg.page.includes("org/vitrine"), JSON.stringify(lg));
  }

  // ── The runs the forge saw ─────────────────────────────────────────────────
  console.log("\n── Les passages vus par la forge (regle 1) ──");
  {
    const w = world();
    let r = await attempt(() => mod.lastRuns());
    check("sans aucune tache : au repos (rien n'est du), jamais silencieuse ni illisible", r.result?.state === "idle" && r.result?.runs.length === 0, show(r));
    await mod.register(route("heure", "20 * * * *"));
    await mod.register(route("jour", "15 8 * * *"));
    w.publish();
    const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
    const seenSince = (file, minutes) => w.at.dates.set(file, { createdAt: ago(minutes), updatedAt: ago(minutes) });
    r = await attempt(() => mod.lastRuns());
    check("une tache tout juste publiee, aucun passage encore : au repos (rien n'etait du), jamais « illisible »", r.result?.state === "idle" && /too recently/.test(r.result?.reason ?? "") && r.result?.watched === "vitrine/heure" && r.result?.late?.length === 0 && contract.alarms(r.result).length === 0, show(r));
    // The same task, published five hours ago, that has never run: its first run is overdue.
    seenSince("cron-heure.yml", 300);
    r = await attempt(() => mod.lastRuns());
    check("la meme, publiee depuis cinq heures, qui n'a jamais tourne : silencieuse, jamais « pas encore » pour toujours", r.result?.state === "silent" && /never run/.test(r.result?.reason ?? "") && r.result?.late?.length === 1 && r.result.late[0].job === "vitrine/heure" && r.result.late[0].never === true && r.result.late[0].lastAt === null, show(r));
    w.at.dates.set("cron-heure.yml", { createdAt: ago(60 * 24 * 30), updatedAt: ago(10) });
    r = await attempt(() => mod.lastRuns());
    check("... comptee depuis le dernier changement que la forge a vu de son automatisme : la date la plus recente, jamais trop tot", r.result?.state === "idle" && r.result.late.length === 0, show(r));
    w.at.dates.set("cron-heure.yml", null);
    r = await attempt(() => mod.lastRuns());
    check("... et quand la forge ne dit pas de quand il date : inconnu, avec la raison", r.result?.state === "unknown" && /does not say when/.test(r.result?.reason ?? "") && contract.alarms(r.result).join() === "unknown", show(r));
    w.at.dates.delete("cron-heure.yml");
    w.at.runs.set("cron-heure.yml", [{ at: ago(50), ok: true }, { at: ago(110), ok: false }]);
    w.at.runs.set("cron-jour.yml", [{ at: ago(600), ok: true }]);
    r = await attempt(() => mod.lastRuns());
    check("le pouls de l'horloge est celui de sa tache la plus frequente : en marche", r.result?.state === "running" && r.result?.everySeconds === 3600 && r.result?.alertAfterSeconds === 7200 && r.result?.runs[0]?.job === "vitrine/heure" && r.result?.runs.length === 3 && r.result.late.length === 0, show(r));
    // The daily task's runs stopped three days ago: the forge drops each task's runs by itself.
    w.at.runs.set("cron-jour.yml", [{ at: ago(60 * 72), ok: true }]);
    r = await attempt(() => mod.lastRuns());
    check("une tache moins frequente dont la forge ne lance plus les passages : le pouls dit « en marche », et la tache est dite en retard", r.result?.state === "running" && r.result?.late?.length === 1 && r.result.late[0].job === "vitrine/jour" && r.result.late[0].everySeconds === 86400 && typeof r.result.late[0].lastAt === "string" && contract.alarms(r.result).join() === "late", show(r));
    w.at.states.set("cron-jour.yml", "disabled_manually");
    r = await attempt(() => mod.lastRuns());
    check("une tache que la personne a mise en sommeil n'est jamais en retard", r.result?.state === "running" && r.result.late.length === 0, show(r));
    w.at.states.set("cron-jour.yml", "disabled_inactivity");
    r = await attempt(() => mod.lastRuns());
    check("... une tache que la FORGE a mise en sommeil d'elle-meme, si : personne ne l'a voulu", r.result?.late?.length === 1 && r.result.late[0].job === "vitrine/jour", show(r));
    w.at.states.delete("cron-jour.yml");
    w.at.runs.set("cron-jour.yml", [{ at: ago(600), ok: true }]);
    w.at.runs.set("cron-heure.yml", [{ at: ago(60 * 5), ok: true }]);
    r = await attempt(() => mod.lastRuns());
    check("au-dela de son plus long ecart et du retard que la forge s'autorise : silencieuse, et la tache suivie est parmi les retardataires", r.result?.state === "silent" && r.result.late.map((l) => l.job).join() === "vitrine/heure" && contract.alarms(r.result).join() === "silent,late", show(r));
    w.at.states.set("cron-heure.yml", "disabled_manually");
    r = await attempt(() => mod.lastRuns());
    check("la tache suivie mise en sommeil : le pouls passe a la tache eveillee suivante", r.result?.state === "running" && r.result?.watched === "vitrine/jour" && r.result?.everySeconds === 86400, show(r));
    w.at.states.set("cron-jour.yml", "disabled_manually");
    r = await attempt(() => mod.lastRuns());
    check("... et sans aucune tache eveillee : au repos, les passages restent montres", r.result?.state === "idle" && r.result?.watched === undefined && r.result?.runs.length === 2 && r.result.late.length === 0, show(r));
    w.at.states.clear();
    const zoned = world();
    await mod.register(route("matin", "0 9 * * *", { timezone: "Europe/Paris" }));
    zoned.publish();
    r = await attempt(() => mod.lastRuns());
    check("un horaire tenu dans un fuseau : une heure de plus avant de s'inquieter (le changement d'heure)", r.result?.alertAfterSeconds === 86400 + 3600 + 3600, show(r));
    use(w);
    w.at.readable = false;
    r = await attempt(() => mod.lastRuns());
    check("une forge illisible : inconnu, jamais silencieuse ni en marche (regle 4), et personne n'est dit en retard", r.result?.state === "unknown" && typeof r.result?.reason === "string" && r.result?.late === undefined, show(r));
    w.at.readable = true;
    const listed = await attempt(() => mod.jobs({ project: "vitrine" }));
    check("chaque tache dit que la seule cle qu'elle lit, le secret du depot, n'atteint que ce projet (regle 3)", listed.result?.length === 2 && listed.result.every((j) => JSON.stringify(j.holds) === JSON.stringify([{ secret: "CRON_SECRET", reaches: "project" }])), show(listed));
  }

  // ── A forge that could not be read ─────────────────────────────────────────
  console.log("\n── Une forge qui n'a pas pu etre lue (regle 4) ──");
  {
    const w = world();
    await mod.register(route("digest"));
    w.publish();
    await mod.register(route("neuve"));
    w.at.readable = false;
    let r = await attempt(() => mod.register(route("autre")));
    check("inscrire : refuse, rien n'est ecrit", r.error?.code === EXIT.ERROR && r.error?.state === "unknown" && w.text("autre") === null, show(r));
    r = await attempt(() => mod.jobs({ project: "vitrine" }));
    check("lister : ce que tient le dossier, dit non confirme avec la raison, jamais une liste vide", r.result?.length === 2 && r.result.every((j) => j.confirmed === false && /could not be read/.test(j.why ?? "")), show(r));
    r = await attempt(() => mod.unregister({ project: "vitrine", task: "jamais-vue" }));
    check("retirer ce que le dossier ne tient pas : une erreur, jamais « elle ne la portait pas »", r.error?.code === EXIT.ERROR && r.error?.state === "unknown", show(r));
    r = await attempt(() => mod.unregister({ project: "vitrine", task: "digest" }));
    check("retirer ce que le dossier tient : retire d'ici, et dit que la forge n'a pas pu etre lue", r.result?.removed === true && r.result?.confirmed === false && /could not be read/.test(r.result?.reason ?? "") && w.text("digest") === null, show(r));
    r = await attempt(() => mod.trigger({ project: "vitrine", task: "digest" }));
    const p = await attempt(() => mod.pause({ project: "vitrine", task: "digest" }));
    check("lancer, mettre en pause : refuses, rien n'est demarre", r.error?.state === "unknown" && p.error?.state === "unknown" && w.at.dispatches.length === 0, show(r));
  }

  // ── The repository's secret ────────────────────────────────────────────────
  console.log("\n── Le secret du depot (regle 2) ──");
  {
    const w = world({ options: { secretSetBy: "administrator" } });
    w.at.secrets.clear();
    let r = await attempt(() => mod.register(route("digest")));
    check("un depot sans le secret : l'inscription le nomme, la tache echouerait a chaque passage", r.result?.secretsChecked === true && JSON.stringify(r.result?.missingSecrets) === '["CRON_SECRET"]', show(r));
    w.publish();
    r = await attempt(() => mod.jobs({ project: "vitrine" }));
    check("... et la liste aussi", JSON.stringify(r.result?.[0]?.missingSecrets) === '["CRON_SECRET"]', show(r));
    w.at.secretsReadable = false;
    r = await attempt(() => mod.register(route("digest")));
    check("une liste de secrets illisible est dite, jamais prise pour un secret qui manque", r.result?.secretsChecked === false && r.result?.missingSecrets === undefined, show(r));
    w.at.secretsReadable = true;
    r = await attempt(() => mod.putSecret("CRON_SECRET_VITRINE", SECRET));
    check("en organisation, le secret du depot est celui de l'administrateur : 6 depuis ce poste, rien n'est ecrit", r.error?.code === EXIT.UNSUPPORTED && /SETUP\.md#secret$/.test(r.error?.procedure ?? "") && w.at.puts.length === 0, show(r));

    const own = world();
    own.at.secrets.clear();
    r = await attempt(() => mod.putSecret("CRON_SECRET_VITRINE", SECRET));
    check("sur le harnais d'une personne, il se pose sous le nom que lit l'automatisme, la valeur jamais rendue", r.result?.put === true && r.result?.replaced === false && r.result?.name === "CRON_SECRET" && own.at.puts[0]?.name === "CRON_SECRET" && own.at.puts[0]?.length === SECRET.length, show(r));
    r = await attempt(() => mod.putSecret("AUTRE_CLE", SECRET));
    check("... et rien d'autre que le secret du projet ne se pose sur cette horloge", r.error?.code === EXIT.UNSUPPORTED && own.at.puts.length === 1, show(r));
    own.at.secretsReadable = false;
    r = await attempt(() => mod.putSecret("CRON_SECRET_VITRINE", SECRET));
    check("des secrets illisibles : rien n'est ecrit (regle 4)", r.error?.state === "unknown" && own.at.puts.length === 1, show(r));
  }

  // ── A public repository, an update, what this folder holds ─────────────────
  console.log("\n── Un depot public, une mise a niveau, ce que tient le dossier ──");
  {
    const pub = world({ isPrivate: false });
    let r = await attempt(() => mod.register(route("digest")));
    check("sur un depot public : aucune minute comptee, mais la forge endort les taches apres 60 jours sans activite", r.result?.sleepsWhenIdle === true && r.result?.minutesPerMonth === undefined && r.result?.runsPerMonth === 30, show(r));

    const w = world();
    check("un dossier sans tache planifiee : rien a dire sans la forge", (await mod.local()).heldHere === false && (await mod.local()).behind === null);
    await mod.register(route("digest"));
    check("un dossier a niveau le dit sans rien demander a la forge", (await mod.local()).heldHere === true && (await mod.local()).behind === false);
    // An automation the harness wrote in an earlier form, untouched since.
    const earlier = markShipped(github.taskText({ task: "digest", schedule: "15 8 * * *", url: "https://vitrine.example/api/cron/digest" }).replace("timeout-minutes: 15", "timeout-minutes: 30"));
    writeFileSync(w.file("digest"), earlier);
    w.publish();
    r = await attempt(() => mod.update({ dryRun: true }));
    check("un automatisme ecrit par une version d'avant du harnais, intact : en retard, a blanc rien ne change", r.result?.behind === true && r.result?.updated === false && w.text("digest") === earlier && (await mod.local()).behind === true && (await mod.status()).reason === "behind", show(r));
    r = await attempt(() => mod.update({}));
    check("la mise a niveau le recrit dans le projet, et dit qu'il attend sa publication", r.result?.updated === true && r.result?.confirmed === false && r.result?.pending === "publication" && /timeout-minutes: 15/.test(w.text("digest")) && untouchedShipped(w.text("digest")), show(r));
    check("... apres quoi il n'y a plus rien a remettre a niveau", (await mod.update({ dryRun: true })).behind === false);
    writeFileSync(w.file("digest"), w.text("digest").replace("15 8 * * *", "16 8 * * *"));
    check("un automatisme retouche a la main n'est jamais « en retard » : il est a la personne", (await mod.update({ dryRun: true })).behind === false);
  }

  // ── A project's scheduled task, in one command ─────────────────────────────
  console.log("\n── La tache planifiee d'un projet, en une commande ──");
  {
    const schedule = await load("scripts", "clock", "schedule-route.mjs");
    const w = world({ options: { secretSetBy: "administrator" } });
    const inject = (over = {}) => ({ clock: { module: mod, options: w.options, projectDir: w.root }, address: async () => "https://vitrine.example/", checkAddress: async () => ({ checked: true, owned: true }), ...over });
    const args = (task, extra = []) => ["--web-dir", w.root, "--project", "vitrine", "--task", task, "--schedule", "15 8 * * *", ...extra];
    const routeFile = (task) => join(w.root, "src", "app", "api", "cron", task, "route.ts");
    let r = await schedule.runCli(args("digest"), inject());
    check("sans le secret du projet dans son .env : 4, rien n'est cree dans le projet", r.code === EXIT.NOT_FOUND && r.out.reason === "no-site-secret" && !existsSync(routeFile("digest")) && w.text("digest") === null, JSON.stringify(r.out));
    writeFileSync(join(w.root, ".env.local"), `CRON_SECRET="${SECRET}"\n`);
    r = await schedule.runCli(args("digest", ["--dry-run"]), inject());
    said(r.out);
    check("a blanc : l'adresse lue chez l'hebergeur, ce qui serait cree, et rien ne bouge", r.code === 0 && r.out.dryRun === true && r.out.url === "https://vitrine.example/api/cron/digest" && r.out.route?.wouldCreate === true && !existsSync(routeFile("digest")) && w.text("digest") === null, JSON.stringify(r.out));
    check("... avec ce que la personne doit savoir avant : ce que la tache compte, la visibilite du depot", r.out.minutesPerMonth === 30 && r.out.visibility === "private" && r.out.sleepsWhenIdle === undefined, JSON.stringify(r.out));
    w.at.scopes = "repo";
    r = await schedule.runCli(args("digest"), inject());
    check("une connexion qui ne peut pas pousser un automatisme : refusee a blanc, ni route ni tache ecrite (C11)", r.code === EXIT.NOT_CONFIGURED && r.out.reason === "no-write-right" && !existsSync(routeFile("digest")) && w.text("digest") === null, JSON.stringify(r.out));
    w.at.scopes = "repo, workflow";
    r = await schedule.runCli(args("digest"), inject());
    said(r.out);
    check("pour de vrai : la route et l'automatisme sont ecrits dans le projet", r.code === 0 && r.out.route?.created === true && /\[CRON:digest\]/.test(readFileSync(routeFile("digest"), "utf8")) && w.text("digest") !== null, JSON.stringify(r.out));
    check("... et la tache n'est pas dite inscrite avant sa publication", r.out.registered === false && r.out.pending === "publication");
    check("... le secret du depot n'est pas touche depuis ce poste : il est a l'administrateur, et la reponse dit ou lire quoi faire", r.out.secret?.put === false && /SETUP\.md#secret$/.test(r.out.secret?.procedure ?? "") && w.at.puts.length === 0 && !JSON.stringify(r.out).includes(SECRET), JSON.stringify(r.out.secret));
    w.at.secrets.clear();
    r = await schedule.runCli(args("digest"), inject());
    check("... et quand le depot ne le tient pas, la reponse le nomme", JSON.stringify(r.out.missingSecrets) === '["CRON_SECRET"]', JSON.stringify(r.out));
    writeFileSync(routeFile("digest"), "// la logique ecrite par la personne\n");
    r = await schedule.runCli(args("digest"), inject());
    check("relancee : la route de la personne n'est jamais ecrasee", r.code === 0 && r.out.route?.created === false && readFileSync(routeFile("digest"), "utf8") === "// la logique ecrite par la personne\n");
    r = await schedule.runCli(args("matin", ["--timezone", "Europe/Paris"]), inject());
    check("un fuseau passe jusqu'a l'automatisme", r.code === 0 && /timezone: "Europe\/Paris"/.test(w.text("matin") ?? ""), JSON.stringify(r.out));
    r = await schedule.runCli(["--web-dir", w.root, "--project", "vitrine", "--task", "souvent", "--schedule", "* * * * *"], inject());
    check("une cadence que cette horloge ne tient pas : refusee avant tout, ni route ni automatisme", r.code === EXIT.UNSUPPORTED && /SETUP\.md#interval$/.test(r.out.procedure ?? "") && !existsSync(routeFile("souvent")) && w.text("souvent") === null, JSON.stringify(r.out));
    r = await schedule.runCli(args("ailleurs"), inject({ checkAddress: async () => ({ checked: true, owned: false }) }));
    check("une adresse qui n'est pas celle du site du projet : refusee avant tout (regle 5)", r.code === EXIT.ERROR && r.out.reason === "not-the-site" && !existsSync(routeFile("ailleurs")) && w.text("ailleurs") === null, JSON.stringify(r.out));
    {
      // The route alone: the task's clock is the administrator's to set, or the site is not online yet.
      const lone = world();
      lone.at.ready = false;
      const alone = (extra = []) => schedule.runCli(["--web-dir", lone.root, "--task", "precise", "--route-only", ...extra], { clock: { module: mod, options: lone.options, projectDir: lone.root }, address: async () => { throw new Error("ne doit pas etre lue"); } });
      r = await alone(["--dry-run"]);
      const file = join(lone.root, "src", "app", "api", "cron", "precise", "route.ts");
      check("la route seule, a blanc : dit ce qui serait cree, et ne cree rien", r.code === 0 && r.out.routeOnly === true && r.out.route?.wouldCreate === true && !existsSync(file), JSON.stringify(r.out));
      r = await alone();
      check("la route seule : creee depuis le meme gabarit, sans rien demander a une horloge ni a la forge", r.code === 0 && r.out.route?.created === true && /\[CRON:precise\]/.test(readFileSync(file, "utf8")) && lone.text("precise") === null && r.out.registered === undefined, JSON.stringify(r.out));
      r = await alone();
      check("... et une route deja la n'est jamais ecrasee", r.code === 0 && r.out.route?.created === false);
    }
    // No key of the host on this machine: the site's address is read the way /host address reads
    // it, through the project's repository (here a stand-in for the forge's command line), never by
    // opening the host's module, which would call any site "never put online". Only where this
    // harness reaches the host through the forge (a collaborator's): a person's reaches it directly.
    if ((await load("scripts", "host", "credentials.mjs")).REACHES_HOST === "forge") {
      const far = world({ options: { secretSetBy: "administrator" } });
      writeFileSync(join(far.root, ".env.local"), `CRON_SECRET="${SECRET}"\n`);
      // The forge, played by the stand-in its module is built against: the project's repository with
      // its automations, the read one sealing the site's address for the key it is sent.
      const ghState = join(WORK, "github-adresse.json");
      const ghRead = () => readFakeState(ghState);
      const automations = ["deploy.yml", "preview.yml", "set-env.yml", "pull-env.yml"];
      const forgeWorld = (address) => ({
        me: "alice",
        repos: {
          "org/vitrine": {
            private: true,
            default_branch: "main",
            archived: false,
            branches: { main: ["c0"] },
            tags: {},
            files: { main: Object.fromEntries(automations.map((f) => [`.github/workflows/${f}`, { content: `name: ${f}\n`, sha: `s-${f}` }])) },
            variables: {},
            secrets: {},
            collaborators: {},
            invitations: [],
            pulls: [],
            workflows: Object.fromEntries(automations.map((f) => [f, { state: "active" }])),
            runs: [],
            protection: {},
          },
        },
        address,
      });
      const saved = Object.fromEntries(["HYPERVIBE_GH_BIN", "FAKE_GITHUB_STATE", "FAKE_GITHUB_TRANSPORT", "HYPERVIBE_FORGE_POLL_MS"].map((k) => [k, process.env[k]]));
      Object.assign(process.env, { HYPERVIBE_GH_BIN: join(HERE, "fixtures", "fake-github.mjs"), FAKE_GITHUB_STATE: ghState, FAKE_GITHUB_TRANSPORT: join(ROOT, "scripts", "host", "transport.mjs"), HYPERVIBE_FORGE_POLL_MS: "0" });
      try {
        const lointaine = () => schedule.runCli(["--web-dir", far.root, "--project", "vitrine", "--task", "lointaine", "--schedule", "15 8 * * *", "--dry-run"], { clock: { module: mod, options: far.options, projectDir: far.root } });
        writeFileSync(ghState, JSON.stringify(forgeWorld({ url: "https://vitrine.example.app", aliases: ["https://vitrine.example.app"] })));
        r = await lointaine();
        const asked = ghRead().repos["org/vitrine"].runs[0];
        check("sans cle de l'hebergeur sur ce poste : l'adresse du site est lue par l'automatisme du depot", r.code === 0 && r.out.url === "https://vitrine.example.app/api/cron/lointaine" && asked?.workflow === "pull-env.yml" && asked.inputs?.what === "address", JSON.stringify(r.out));
        writeFileSync(ghState, JSON.stringify(forgeWorld(null)));
        r = await lointaine();
        check("... et un site sans adresse de production le dit avec les mots de l'hebergeur (7), sans rien creer", r.code === EXIT.NOT_CONFIGURED && r.out.reason === "no-address" && /never deployed to production/.test(r.out.error ?? "") && !existsSync(join(far.root, "src", "app", "api", "cron", "lointaine")) && far.text("lointaine") === null, JSON.stringify(r.out));
      } finally {
        for (const [k, v] of Object.entries(saved)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    }
    {
      // A flag is never another flag's value, nor written with `=`: read as they were, both meant
      // "no blank run" (or "not the route alone"), and the run was real.
      r = await schedule.runCli(args("nuit", ["--timezone", "--dry-run"]), inject());
      check("un drapeau donne en valeur d'un autre est refuse, rien ne bouge (--timezone --dry-run)", r.code === EXIT.ERROR && /takes a value, and/.test(r.out.error ?? "") && !existsSync(routeFile("nuit")) && w.text("nuit") === null, JSON.stringify(r.out));
      r = await schedule.runCli(args("nuit", ["--dry-run=false"]), inject());
      check("... et un drapeau ecrit avec = aussi (--dry-run=false)", r.code === EXIT.ERROR && /takes no value/.test(r.out.error ?? "") && !existsSync(routeFile("nuit")) && w.text("nuit") === null, JSON.stringify(r.out));
      r = await schedule.runCli(args("nuit", ["--url", "--route-only"]), inject());
      check("... --route-only pris pour une adresse : refuse, ni route ni automatisme", r.code === EXIT.ERROR && /takes a value, and/.test(r.out.error ?? "") && !existsSync(routeFile("nuit")) && w.text("nuit") === null, JSON.stringify(r.out));
    }
    check("le script ne nomme aucun fournisseur", !/cloudflare|wrangler|workers\.dev|scaleway|github|\bgh\b|neon|vercel|brevo|resend|supabase/i.test(readFileSync(join(ROOT, "scripts", "clock", "schedule-route.mjs"), "utf8")));
  }

  // ── Through the facade, and this harness's default ─────────────────────────
  console.log("\n── Par la facade, et le defaut de ce harnais ──");
  {
    const w = world();
    const inject = { module: mod, options: w.options, projectDir: w.root, checkAddress: async () => ({ checked: true, owned: true }) };
    const cli = (argv, extra = {}) => facade.runCli([...argv, "--project-dir", w.root], { ...inject, ...extra });
    let r = await cli(["register"], { stdin: JSON.stringify(route("digest")) });
    said(r.out);
    check("une inscription par la facade : ecrite, pas encore inscrite, et le dit", r.code === 0 && r.out.registered === false && r.out.pending === "publication" && r.out.provider === "forge" && r.out.address?.owned === true, JSON.stringify(r.out));
    w.publish();
    r = await cli(["inventory", "--project", "vitrine"]);
    check("l'inventaire d'un projet par la facade", r.code === 0 && r.out.jobs.length === 1 && r.out.jobs[0].confirmed === true, JSON.stringify(r.out));
    r = await cli(["status"]);
    check("l'etat par la facade : le modele a declencheurs, sans cle", r.code === 0 && r.out.model === "triggers" && r.out.state === "deployed", JSON.stringify(r.out));
    r = await cli(["requirements"]);
    check("ce qu'il lui faut sur un poste : l'outil de la forge, aucune cle a elle", r.out.clis?.length === 1 && typeof r.out.clis[0].name === "string" && Array.isArray(r.out.secrets) && r.out.secrets.length === 0 && r.out.credential === null && r.out.setup === "scripts/clock/providers/forge/SETUP.md", JSON.stringify(r.out));
    r = await cli(["remove", "--project", "vitrine", "--confirm", "vitrine"]);
    said(r.out);
    check("retirer le projet par la facade retire ses automatismes du dossier, et dit que la forge les fait encore tourner", r.code === 0 && w.text("digest") === null && r.out.confirmed === false, JSON.stringify(r.out));
    r = await cli(["migrate", "--dry-run"]);
    check("rien d'une version d'avant a reprendre ici : 6", r.code === EXIT.UNSUPPORTED, JSON.stringify(r.out));

    const source = readFileSync(join(ROOT, "scripts", "clock", "providers", "forge", "index.mjs"), "utf8");
    const sheet = readFileSync(join(ROOT, "scripts", "clock", "providers", "forge", "SETUP.md"), "utf8");
    const WORDS = /github|\bgh\b|gitlab|actions\b|cloudflare|wrangler|vercel|scaleway/i;
    check("le module ne nomme aucun fournisseur : tout de la forge passe par sa facade", !WORDS.test(source) && /forge\/forge\.mjs/.test(source), WORDS.exec(source)?.[0]);
    check("sa fiche non plus", !WORDS.test(sheet), WORDS.exec(sheet)?.[0]);
    check("sa fiche dit comment un projet en part pour une autre horloge : ses taches retirees et publiees d'abord, puis son propre choix retire", /\{#move\}/.test(sheet) && /node "\$CLOCK" use --unset/.test(sheet) && /node "\$CLOCK" unregister --project <project> --task <task>/.test(sheet));
    // This harness's own default: opened by the facade with no manifest anywhere.
    const credentials = await load("scripts", "clock", "credentials.mjs");
    if (credentials.DEFAULT_CLOCK?.provider === "forge") {
      const home = process.env.HYPERVIBE_STACK_HOME;
      process.env.HYPERVIBE_STACK_HOME = join(WORK, "aucun-poste");
      try {
        const st = await facade.openClock({ projectDir: w.root });
        const put = await attempt(() => st.module.putSecret("CRON_SECRET_VITRINE", SECRET));
        check("ce harnais prend la forge pour horloge par defaut, et y laisse le secret du depot a l'administrateur", st.provider === "forge" && st.source === "harness" && put.error?.code === EXIT.UNSUPPORTED, `${st.provider} ${st.source} ${put.error?.code}`);
      } finally {
        if (home === undefined) delete process.env.HYPERVIBE_STACK_HOME;
        else process.env.HYPERVIBE_STACK_HOME = home;
      }
    }

    // A project's own choice (lot 7, 3d): the forge's schedule written in its stack manifest, the
    // way a person without a shared clock runs a project's tasks, then taken out to move them.
    // Nothing here reaches a forge: the module is opened, never asked.
    const p = world();
    const home = process.env.HYPERVIBE_STACK_HOME;
    process.env.HYPERVIBE_STACK_HOME = join(WORK, "aucun-poste");
    try {
      const file = join(p.root, ".hypervibe", "stack.json");
      const kept = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null);
      let u = await facade.runCli(["use", "forge", "--project-dir", p.root]);
      check("use forge : le choix du projet ecrit dans son manifeste, a enregistrer avec lui", u.code === 0 && u.out.clock === "forge" && kept()?.clock === "forge", JSON.stringify(u.out));
      let st = await facade.openClock({ projectDir: p.root });
      check("... la facade ouvre alors la forge pour ce projet, choisie par lui", st.provider === "forge" && st.source === "project", `${st.provider} ${st.source}`);
      // The harness's own rule for this module, if it has one, is kept whatever the project's manifest says.
      const rule = credentials.DEFAULT_CLOCK?.provider === "forge" ? credentials.DEFAULT_CLOCK.options?.secretSetBy : undefined;
      writeFileSync(file, JSON.stringify({ clock: { provider: "forge", secretSetBy: "le-projet" } }));
      // Since the review of the 3.5.0 beta, a project's manifest that sets it is refused outright, by
      // name, whatever the harness's own rule (`rule` stays the harness's, untouched).
      let refus = null;
      try { await facade.openClock({ projectDir: p.root }); } catch (e) { refus = e; }
      check("un manifeste de projet ne leve jamais la regle du harnais sur le secret du depot (il arrive avec un clone) : refuse, par son nom", refus?.code === 1 && /"secretSetBy"/.test(refus.message) && (rule === undefined || typeof rule === "string"), refus?.message);
      writeFileSync(file, JSON.stringify({ clock: { provider: "forge" } }));
      st = await facade.openClock({ projectDir: p.root });
      writeFileSync(file, JSON.stringify({ clock: "forge" }));
      u = await facade.runCli(["use", "--unset", "--project-dir", p.root]);
      check("use --unset : le choix du projet retire, le manifeste reste vide part, et la reponse dit l'horloge suivie desormais", u.code === 0 && u.out.removed === true && u.out.fileRemoved === true && kept() === null && typeof u.out.follows === "string" && u.out.chosenBy !== "project" && (u.out.follows !== "forge" || credentials.DEFAULT_CLOCK?.provider === "forge"), JSON.stringify(u.out));
      u = await facade.runCli(["use", "--unset", "--project-dir", p.root]);
      check("... relance : rien a retirer, rien ne bouge", u.code === 0 && u.out.removed === false && kept() === null, JSON.stringify(u.out));
      writeFileSync(file, JSON.stringify({ clock: "forge", db: "une-base" }));
      u = await facade.runCli(["use", "--unset", "--project-dir", p.root]);
      check("... un manifeste qui choisit aussi autre chose le garde : seule l'horloge part", u.code === 0 && u.out.removed === true && !u.out.fileRemoved && JSON.stringify(kept()) === '{"db":"une-base"}', JSON.stringify(u.out));
      u = await facade.runCli(["use", "forge", "--unset", "--project-dir", p.root]);
      check("use --unset avec un fournisseur : refuse, rien ne bouge", u.code === EXIT.ERROR && JSON.stringify(kept()) === '{"db":"une-base"}', JSON.stringify(u.out));
      writeFileSync(file, "{pas du json");
      u = await facade.runCli(["use", "--unset", "--project-dir", p.root]);
      check("un manifeste illisible : erreur, jamais efface", u.code === EXIT.ERROR && readFileSync(file, "utf8") === "{pas du json", JSON.stringify(u.out));
    } finally {
      if (home === undefined) delete process.env.HYPERVIBE_STACK_HOME;
      else process.env.HYPERVIBE_STACK_HOME = home;
    }
  }

  // ── The right to write an automation (C11), a visibility not said (C19), a forge down ──
  console.log("\n── Le droit d'ecrire un automatisme (C11), une visibilite tue (C19), une forge en panne ──");
  {
    const w = world();
    w.at.scopes = "repo, read:org";
    let r = await attempt(() => mod.register(route("digest")));
    check("une connexion qui ne peut pas pousser un automatisme : refusee avant d'ecrire, avec la fiche, rien n'est ecrit (C11)", r.error?.code === EXIT.NOT_CONFIGURED && r.error?.reason === "no-write-right" && /SETUP\.md#forge$/.test(r.error?.procedure ?? "") && w.text("digest") === null, show(r));
    r = await attempt(() => mod.register(route("digest"), { dryRun: true }));
    check("... et l'essai a blanc refuse deja, sans rien ecrire", r.error?.reason === "no-write-right" && w.text("digest") === null, show(r));
    w.at.scopes = undefined;
    r = await attempt(() => mod.register(route("digest")));
    check("une connexion qui ne dit pas ce qu'elle peut : la tache s'ecrit, et la reponse dit qu'on ne sait pas (null), jamais devine", r.result?.written === true && r.result?.mayWriteAutomations === null && w.text("digest") !== null, show(r));
    w.publish();
    w.at.scopes = "repo";
    r = await attempt(() => mod.register(route("digest")));
    check("une tache deja publiee telle quelle ne demande rien a pousser : rien n'est refuse", r.result?.registered === true && r.result?.unchanged === true, show(r));

    const unsaid = world();
    const data = readFakeState(unsaid.stateFile);
    data.repos["org/vitrine"].visibilityUnsaid = true;
    writeFileSync(unsaid.stateFile, JSON.stringify(data));
    r = await attempt(() => mod.register(route("digest"), { dryRun: true }));
    const st = await attempt(() => mod.status());
    check("une visibilite que la forge ne dit pas : inconnue, et les deux cas dits, jamais devines (C19)", r.result?.visibility === "unknown" && r.result?.minutesPerMonth === 30 && r.result?.sleepsWhenIdle === true && st.result?.private === null, `${show(r)} | ${show(st)}`);
    const known = world({ isPrivate: true });
    r = await attempt(() => mod.register(route("digest"), { dryRun: true }));
    check("... et une visibilite dite est dite", r.result?.visibility === "private" && r.result?.sleepsWhenIdle === undefined, show(r));

    // A project opened after another: its own repository, never the one opened before.
    const atelier = world({ repo: "org/atelier" });
    const first = await attempt(() => mod.register(route("digest")));
    atelier.publish();
    r = await attempt(() => mod.jobs({}));
    check("un projet ouvert apres un autre : SON depot, jamais celui ouvert avant", first.result?.written === true && r.result?.length === 1 && r.result[0].project === "atelier", `${show(first)} | ${show(r)}`);

    const down = world();
    down.at.down = true;
    r = await attempt(() => mod.status());
    const reg = await attempt(() => mod.register(route("digest")));
    check("une forge en panne, qui ne dit meme pas qui est connecte : etat inconnu, a reessayer, jamais « pas connecte » (regle 4)", r.result?.state === "unknown" && r.result?.reason === "unreachable" && reg.error?.code === EXIT.ERROR && reg.error?.state === "unknown" && down.text("digest") === null, `${show(r)} | ${show(reg)}`);
    use(known);
  }

  // ── The project's own forge, not the default one ───────────────────────────
  // The forge kept in memory: a step of ten minutes, no timezone, tasks of its own form. The clock
  // holds a task to the scheduler of the PROJECT's forge, whatever its own sheet says.
  console.log("\n── La forge du projet, pas celle par defaut ──");
  {
    const memory = memoryForge({ me: "alice" });
    const root = join(WORK, "projet-memoire");
    mkdirSync(root, { recursive: true });
    git(root, "init", "-q");
    git(root, "remote", "add", "origin", "https://forge.memoire/org/vitrine.git");
    memory.seed("org/vitrine", { secrets: { CRON_SECRET: "x" } });
    const fg = { provider: "memoire", displayName: memory.module.meta.displayName, source: "injected", module: memory.module, projectDir: root, identity: "injected" };
    mod.configure({ options: { forge: fg }, projectDir: root });
    const local = (task) => join(root, memory.module.taskPath(task));
    const publish = () => {
      for (const task of [...new Set(readdirSync(join(root, ".forge", "automations")).map((f) => memory.module.taskOf(f)).filter(Boolean))]) {
        memory.seedTask("org/vitrine", task, { text: readFileSync(local(task), "utf8") });
      }
    };
    let r = await attempt(() => mod.register(route("digest", "*/5 * * * *")));
    check("un pas que la forge du projet ne tient pas : refuse avec SON pas le plus court, celui de la fiche de l'horloge n'y fait rien", r.error?.code === EXIT.UNSUPPORTED && r.error?.minIntervalSeconds === 600 && mod.meta.minIntervalSeconds === 300 && !existsSync(local("digest")), show(r));
    r = await attempt(() => mod.register(route("digest", "0 9 * * *", { timezone: "Europe/Paris" })));
    check("... un fuseau qu'elle ne tient pas : refuse, en la nommant", r.error?.code === EXIT.UNSUPPORTED && /Planificateur en mémoire/.test(r.error?.procedure ?? "") && !existsSync(local("digest")), show(r));
    r = await attempt(() => mod.register(route("digest", "*/10 * * * *")));
    const text = existsSync(local("digest")) ? readFileSync(local("digest"), "utf8") : null;
    check("une tache s'ecrit dans la forme et a la place que dit la forge du projet, marquee du harnais", r.result?.pending === "publication" && r.result?.file === ".forge/automations/tache-digest" && text !== null && untouchedShipped(text) && memory.module.readTask(text)?.schedule === "*/10 * * * *", show(r));
    publish();
    const listed = await attempt(() => mod.jobs({}));
    check("... publiee, la forge la porte : confirmee, avec le secret que lit la forge du projet", listed.result?.length === 1 && listed.result[0].confirmed === true && listed.result[0].enabled === true && JSON.stringify(listed.result[0].secrets) === '["CRON_SECRET"]', show(listed));
    r = await attempt(() => mod.trigger({ project: "vitrine", task: "digest" }));
    check("... et se lance a la main, CE passage suivi jusqu'au bout", r.result?.started === true && r.result?.ok === true && memory.state.calls.some((c) => c[0] === "runTask"), show(r));
    r = await attempt(() => mod.pause({ project: "vitrine", task: "digest" }));
    check("... se met en pause, relue a la forge", r.result?.enabled === false && r.result?.confirmed === true, show(r));
    memory.state.mayWriteAutomations = false;
    r = await attempt(() => mod.register(route("autre", "0 8 * * *")));
    check("le droit d'ecrire un automatisme est celui que dit la forge du projet (C11)", r.error?.reason === "no-write-right" && !existsSync(local("autre")), show(r));
    memory.state.mayWriteAutomations = true;
    const lim = await mod.limits();
    check("ses plafonds sont ceux de la forge du projet", lim.minIntervalSeconds === 600 && lim.checked === memory.module.meta.scheduler.checked, JSON.stringify(lim));
    // A forge that carries no scheduled task: its module says where to go instead.
    const bare = { ...fg, module: { ...memory.module, meta: { ...memory.module.meta, scheduler: undefined, unsupported: { ...memory.module.meta.unsupported, scheduledTasks: "Cette forge ne planifie rien : choisissez une autre horloge." } } } };
    mod.configure({ options: { forge: bare }, projectDir: root });
    r = await attempt(() => mod.register(route("autre", "0 8 * * *")));
    check("une forge qui ne porte aucune tache planifiee : 6, avec la procedure que donne SON module, rien n'est ecrit", r.error?.code === EXIT.UNSUPPORTED && /choisissez une autre horloge/.test(r.error?.procedure ?? "") && !existsSync(local("autre")), show(r));
  }

  // ── A forge that keeps a task's schedule apart from its file (lot 7, 5f-4) ──
  console.log("\n── Une forge qui garde la planification a part de son fichier (5f-4) ──");
  {
    const memory = memoryForge({ me: "alice" });
    memory.state.schedulesApart = true;
    // The ONE file this forge reads to find its automations, as GitLab reads its root file.
    const ROOT_FILE = ".forge/racine.yml";
    const rootText = markShipped("inclut: .forge/automations\n");
    memory.state.ciRoot = { path: ROOT_FILE, content: rootText, keeps: (t) => t.includes(".forge/automations"), procedure: "SETUP.md#racine" };
    const root = join(WORK, "projet-a-part");
    mkdirSync(root, { recursive: true });
    git(root, "init", "-q");
    git(root, "remote", "add", "origin", "https://forge.memoire/org/apart.git");
    memory.seed("org/apart", { secrets: { CRON_SECRET: "x" } });
    const fg = { provider: "memoire", displayName: memory.module.meta.displayName, source: "injected", module: memory.module, projectDir: root, identity: "injected" };
    mod.configure({ options: { forge: fg }, projectDir: root });
    const local = (task) => join(root, memory.module.taskPath(task));
    const schedules = () => memory.state.repos.get("org/apart").schedules ?? new Map();
    const rootNow = () => (existsSync(join(root, ROOT_FILE)) ? readFileSync(join(root, ROOT_FILE), "utf8") : null);
    const asked = (verb) => memory.state.calls.filter((c) => c[0] === verb);
    const publish = (task) => memory.seedTask("org/apart", task, { text: readFileSync(local(task), "utf8"), armed: false });

    let r = await attempt(() => mod.register(route("digest", "*/10 * * * *")));
    const made = schedules().get("tache-digest");
    check(
      "une tache s'ecrit, et sa planification est faite a la forge des l'inscription, au nom de qui agit : le passage suivant, qui previent la forge",
      r.result?.pending === "publication" && r.result?.armed === true && r.result?.nextRunAt === "2026-10-10T09:00:00.000Z" && r.result?.scheduleOwner === "alice" && made?.schedule === "*/10 * * * *" && made?.label === "digest" && existsSync(local("digest")),
      show(r),
    );
    check("... avec le fichier que lit la forge, ecrit puisqu'il manquait, et nomme pour etre publie", r.result?.rootFile === ROOT_FILE && rootNow() === rootText, show(r));
    publish("digest");
    let listed = await attempt(() => mod.jobs({}));
    check("... publiee, la forge la porte et la lance : confirmee, eveillee", listed.result?.length === 1 && listed.result[0].confirmed === true && listed.result[0].enabled === true, show(listed));
    schedules().delete("tache-digest");
    listed = await attempt(() => mod.jobs({}));
    check("un fichier publie dont la forge ne garde aucune planification : dit, et ce qui la refait est nomme", listed.result?.[0]?.enabled === false && /register/.test(listed.result?.[0]?.why ?? ""), show(listed));
    r = await attempt(() => mod.register(route("digest", "*/10 * * * *")));
    check("... l'inscrire de nouveau la refait : confirmee, eveillee, le fichier de la forge laisse tel quel", r.result?.registered === true && r.result?.confirmed === true && r.result?.enabled === true && schedules().has("tache-digest") && r.result?.rootFile === undefined, show(r));
    const before = asked("disarmSchedule").length;
    r = await attempt(() => mod.unregister({ project: "apart", task: "digest" }));
    check(
      "retiree : sa planification part de la forge d'abord, la tache ne tourne plus, son fichier reste a retirer de la branche principale",
      r.result?.removed === true && r.result?.confirmed === true && r.result?.disarmed === true && r.result?.pending === "publication" && !schedules().has("tache-digest") && asked("disarmSchedule").length === before + 1 && !existsSync(local("digest")),
      show(r),
    );
    r = await attempt(() => mod.unregister({ project: "apart", task: "jamais" }));
    check("... une tache qu'elle ne porte pas, ni ici ni a la forge : rien n'est dit retire", r.result?.removed === false, show(r));

    // The root file of the person's own.
    writeFileSync(join(root, ROOT_FILE), "la mienne\ninclut: .forge/automations\n", "utf8");
    r = await attempt(() => mod.register(route("veille", "0 8 * * *")));
    check("le fichier de la forge, a la personne et qui inclut le dossier : garde tel quel", r.result?.armed === true && r.result?.rootFile === undefined && rootNow() === "la mienne\ninclut: .forge/automations\n", show(r));
    writeFileSync(join(root, ROOT_FILE), "la mienne, sans rien inclure\n", "utf8");
    const arms = asked("armSchedule").length;
    r = await attempt(() => mod.register(route("autre", "0 8 * * *")));
    check(
      "... a la personne et qui ne l'inclut pas : jamais remplace sans son mot, ce qu'il faut y ajouter dit, rien n'est ecrit ni fait a la forge",
      r.error?.reason === "root-not-including" && r.error?.procedure === "SETUP.md#racine" && !existsSync(local("autre")) && asked("armSchedule").length === arms && rootNow() === "la mienne, sans rien inclure\n",
      show(r),
    );
    writeFileSync(join(root, ROOT_FILE), markShipped("une version d'avant\n"), "utf8");
    r = await attempt(() => mod.register(route("autre", "0 8 * * *")));
    check("... une version d'avant du harnais, que personne n'a touchee : remplacee", r.result?.rootFile === ROOT_FILE && rootNow() === rootText, show(r));

    // What the project's forge says of a public repository (its scheduler's sheet): its runs count,
    // and nothing sleeps for want of activity.
    memory.seed("org/publique", { private: false, secrets: { CRON_SECRET: "x" } });
    const pub = join(WORK, "projet-public-a-part");
    mkdirSync(pub, { recursive: true });
    git(pub, "init", "-q");
    git(pub, "remote", "add", "origin", "https://forge.memoire/org/publique.git");
    const counting = { ...fg, projectDir: pub, module: { ...memory.module, meta: { ...memory.module.meta, scheduler: { ...memory.module.meta.scheduler, billsPublic: true } } } };
    mod.configure({ options: { forge: counting }, projectDir: pub });
    r = await attempt(() => mod.register(route("publique", "0 8 * * *"), { dryRun: true }));
    check("un depot public chez une forge qui compte aussi ses passages : les minutes dites, aucune mise en sommeil supposee", r.result?.visibility === "public" && r.result?.minutesPerMonth > 0 && r.result?.sleepsWhenIdle === undefined, show(r));
    mod.configure({ options: { forge: fg }, projectDir: root });

    // A forge that refuses the schedule: the file is written, and said so.
    memory.state.failOn = "armSchedule";
    r = await attempt(() => mod.register(route("refusee", "0 8 * * *")));
    check("une planification que la forge refuse : dit, avec le fichier deja ecrit et le geste qui reprend", r.error?.code === EXIT.ERROR && /register it again/.test(r.error?.message ?? "") && existsSync(local("refusee")), show(r));
    memory.state.failOn = null;
  }

  // ── Rule 2 ─────────────────────────────────────────────────────────────────
  console.log("\n── Regle 2 ──");
  check("aucune reponse ne porte le secret du projet", !SAID.join("\n").includes(SECRET));
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) process.exit(1);
