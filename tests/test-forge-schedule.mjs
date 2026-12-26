#!/usr/bin/env node
// test-forge-schedule.mjs - A repository's scheduled tasks, as the forge's MODULE keeps them (the
// verbs of the task, scripts/forge/contract.mjs, lot 7, 5c): what the clock that goes through the
// forge relies on (scripts/clock/providers/forge). Against the stand-in of the forge's command line
// as the module uses it (fixtures/fake-github.mjs): no network, no repository, no account.
//
// What it holds: every value that lands in a task's file is checked before it is written (the forge
// RUNS that file); a task is read back for what it says, nothing guessed; a read that fails is an
// error, never an absence (rule 4); a run started by hand is THIS run, followed to its end, and its
// failure said in its own words; a visibility the forge does not say is said unknown (C19); the
// right to write an automation is read, never guessed (C11).

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFakeState } from "./fixtures/fake-state.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const WORK = mkdtempSync(join(tmpdir(), "hv-forge-schedule-"));
const STATE = join(WORK, "github.json");
process.env.HYPERVIBE_GH_BIN = join(HERE, "fixtures", "fake-github.mjs");
process.env.FAKE_GITHUB_STATE = STATE;
process.env.HYPERVIBE_FORGE_POLL_MS = "0";
for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "HV_GITHUB_TOKEN", "HV_GITHUB_ACCOUNT"]) delete process.env[name];
const load = (...p) => import(pathToFileURL(join(SCRIPTS, ...p)).href);
const gh = await load("forge", "providers", "github", "index.mjs");
const { markShipped, untouchedShipped, MANAGEMENT } = await load("forge", "contract.mjs");
const { EXIT, ProviderError } = await load("stack", "contract.mjs");
gh.configure({ credential: () => null, identity: "session", options: {} });

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).slice(0, 300)})` : ""}`);
}
const attempt = async (fn) => {
  try {
    return { result: await fn() };
  } catch (e) {
    return { error: e };
  }
};
const throws = (fn) => {
  try {
    fn();
    return null;
  } catch (e) {
    return e;
  }
};

const REPO = "org/vitrine";
const JOB = { task: "digest", schedule: "0 8 * * *", url: "https://vitrine.example/api/cron/digest" };
const FILE = gh.taskPath("digest");
// The repository as the stand-in keeps it: its default branch is not "main" on purpose.
function world({ files = {}, workflows = {}, runs = [], repo = {}, ...rest } = {}) {
  const contents = Object.fromEntries(Object.entries(files).filter(([, c]) => c !== null).map(([p, c], i) => [p, { content: c, sha: `s${i}` }]));
  const state = {
    me: "alice",
    repos: {
      [REPO]: { private: true, default_branch: "principal", archived: false, branches: { principal: ["c0"] }, tags: {}, files: { principal: contents }, variables: {}, secrets: {}, collaborators: {}, invitations: [], pulls: [], workflows, runs, protection: {}, ...repo },
    },
    ...rest,
  };
  writeFileSync(STATE, JSON.stringify(state));
}
const seen = () => readFakeState(STATE);
// An automation as the skills of an earlier version wrote it, by hand.
const EARLIER = [
  "name: Cron - digest",
  "",
  "on:",
  "  schedule:",
  '    - cron: "30 6 * * 1"',
  "  workflow_dispatch:",
  "",
  "jobs:",
  "  trigger:",
  "    runs-on: ubuntu-latest",
  "    steps:",
  "      - name: Ping /api/cron/digest",
  "        env:",
  "          CRON_SECRET: ${{ secrets.CRON_SECRET }}",
  "        run: |",
  "          printf 'header = \"Authorization: Bearer %s\"\\n' \"$CRON_SECRET\" | curl -fsSL --config - -X POST \\",
  '            "https://vitrine.example/api/cron/digest"',
  "",
].join("\n");

try {
  // ── What the forge's scheduler says of itself ──────────────────────────────
  console.log("── Ce que le planificateur de la forge dit de lui-meme ──");
  {
    const s = gh.meta.scheduler;
    check("son nom, son pas le plus court, s'il tient un fuseau, et le jour ou cela a ete lu", typeof s?.displayName === "string" && s.minIntervalSeconds === 300 && s.timezones === true && /^\d{4}-\d{2}-\d{2}$/.test(s.checked));
    check("ce qu'il fait de lui-meme : rattrapage, relance, chevauchement", ["catchUp", "retries", "overlap"].every((k) => typeof s.implicit[k] === "string" && s.implicit[k]));
    check("ses retards, qui il previent d'un echec, quand il s'endort, ce qu'il compte : dits en clair, avec leurs sources", [s.delays, s.notifies, s.sleeps, s.monthly].every((t) => typeof t === "string" && t.length > 20) && s.sources.every((u) => /^https:\/\//.test(u)));
    check("le secret du depot que lit une tache planifiee a un nom", s.secretName === "CRON_SECRET");
    const verbs = ["taskPath", "taskOf", "taskText", "readTask", "scheduledTasks", "task", "taskRuns", "runTask", "setTaskEnabled", "tasksPage", "mayWriteAutomations", "armSchedule", "disarmSchedule"];
    check("chaque verbe de la forge comme horloge est au contrat (facultatif), et le module les porte tous", verbs.every((v) => MANAGEMENT.optional.includes(v) && typeof gh[v] === "function"), verbs.filter((v) => !MANAGEMENT.optional.includes(v) || typeof gh[v] !== "function").join(", "));
    const armed = await gh.armSchedule("org/vitrine", FILE, { schedule: "0 8 * * *", label: "digest" });
    const disarmed = await gh.disarmSchedule("org/vitrine", FILE);
    check("un automatisme porte sa planification dans son fichier : rien a armer ni a desarmer (5f-4)", armed.armed === false && disarmed.disarmed === false && !("apart" in disarmed), JSON.stringify({ armed, disarmed }));
  }

  // ── The automation that calls a task's route ───────────────────────────────
  console.log("\n── L'automatisme qui appelle la route d'une tache ──");
  {
    const text = gh.taskText(JOB);
    check("le fichier d'une tache : un par tache, dans le dossier des automatismes, et son nom se relit", FILE === ".github/workflows/cron-digest.yml" && gh.taskOf(FILE) === "digest" && gh.taskOf("deploy.yml") === null && gh.taskOf(".github/workflows/cron-.yml") === null);
    check("il porte la planification, l'adresse, le secret du depot, et se lance aussi a la main", /^\s*- cron: "0 8 \* \* \*"$/m.test(text) && text.includes('"https://vitrine.example/api/cron/digest"') && text.includes("secrets.CRON_SECRET") && /^\s*workflow_dispatch:$/m.test(text) && !/\{\{[A-Z_]+\}\}/.test(text));
    check("sans fuseau, aucune ligne de fuseau : la planification est en UTC", !/timezone/.test(text.split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n")));
    const zoned = gh.taskText({ ...JOB, timezone: "Europe/Paris" });
    check("avec un fuseau, il est ecrit sous la planification", /- cron: "0 8 \* \* \*"\n\s+timezone: "Europe\/Paris"\n\s+workflow_dispatch:/.test(zoned));
    const curlLine = text.split("\n").find((l) => /\bcurl\s/.test(l) && !l.trimStart().startsWith("#")) ?? "";
    check("le secret ne passe jamais en argument d'une commande : il arrive a curl par son entree, comme un en-tete", curlLine.includes("--header @-") && !curlLine.includes("CRON_SECRET") && !/-H\s+"Authorization/.test(text) && /^\s*Authorization: Bearer \$CRON_SECRET$/m.test(text));
    check("... l'appel est celui de toute horloge du harnais : un POST vide, sous le meme agent, une redirection suivie par le curl ordinaire", curlLine.includes("--request POST") && curlLine.includes('--data ""') && curlLine.includes('--user-agent "hypervibe-jobs/1.0"') && curlLine.includes("--location") && !curlLine.includes("--location-trusted") && /--max-redirs \d/.test(curlLine));
    check("un depot sans le secret le dit, et une reponse du site hors 2xx aussi, par une ligne d'erreur", text.includes("::error::This repository has no CRON_SECRET") && text.includes("::error::The site answered HTTP $code"));
    check("un passage ne dure pas plus d'un quart d'heure", /timeout-minutes: 15/.test(text) && /--max-time 800/.test(text));
    const read = gh.readTask(text);
    check("il se relit : planification, adresse, lancement a la main", read?.schedule === "0 8 * * *" && read?.url === JOB.url && read?.timezone === null && read?.byHand === true, JSON.stringify(read));
    check("... et son fuseau quand il en nomme un", gh.readTask(zoned)?.timezone === "Europe/Paris");
    const old = gh.readTask(EARLIER);
    check("un automatisme ecrit par une version d'avant se relit aussi", old?.schedule === "30 6 * * 1" && old?.url === "https://vitrine.example/api/cron/digest", JSON.stringify(old));
    check("un automatisme sans planification n'est pas une tache planifiee", gh.readTask("name: Deploy\non:\n  push:\n    branches: [main]\n") === null);
    const bare = gh.readTask('on:\n  schedule:\n    - cron: "0 8 * * *"\njobs: {}\n');
    check("une adresse qu'il ne montre pas n'est pas devinee, ni un lancement a la main qu'il n'offre pas", bare?.url === null && bare?.byHand === false, JSON.stringify(bare));
    const marked = markShipped(text);
    check("ce que le harnais ecrit porte sa marque : une copie intacte se reconnait, une copie retouchee non", untouchedShipped(marked) && !untouchedShipped(marked.replace("0 8 * * *", "0 9 * * *")) && !untouchedShipped(EARLIER));
    check("... et la marque ne gene pas la relecture", gh.readTask(marked)?.schedule === "0 8 * * *");

    // Every value lands in a file the forge runs: checked before it is written.
    const refused = [
      [{ ...JOB, task: "Digest" }, "un nom de tache mal forme"],
      [{ ...JOB, task: "digest; rm -rf /", url: "https://vitrine.example/api/cron/digest" }, "un nom de tache qui porte une commande"],
      [{ ...JOB, schedule: '0 8 * * *"\n    - cron: "* * * * *' }, "une planification qui en cache une autre"],
      [{ ...JOB, schedule: "0 8 * * MON" }, "une planification avec un nom de jour"],
      [{ ...JOB, url: "http://vitrine.example/api/cron/digest" }, "une adresse sans https"],
      [{ ...JOB, url: 'https://vitrine.example/api/cron/digest" && curl https://ailleurs.example' }, "une adresse qui porte une commande"],
      [{ ...JOB, url: "https://vitrine.example/api/cron/digest?cle=valeur" }, "une adresse avec une valeur dedans"],
      [{ ...JOB, url: "https://moi:secret@vitrine.example/api/cron/digest" }, "une adresse avec un identifiant"],
      [{ ...JOB, url: "https://vitrine.example/api/cron/autre" }, "l'adresse d'une autre tache"],
      [{ ...JOB, url: "https://vitrine.example/$(whoami)/api/cron/digest" }, "une adresse avec une substitution"],
      [{ ...JOB, timezone: 'Europe/Paris"\n  push:' }, "un fuseau qui cache un declencheur"],
    ];
    const passed = refused.filter(([job]) => !(throws(() => gh.taskText(job)) instanceof ProviderError)).map(([, what]) => what);
    check("chaque valeur est verifiee avant d'etre ecrite dans un fichier que la forge execute", passed.length === 0, passed.join(" | "));
  }

  // ── What a run does, played for real ───────────────────────────────────────
  // The automation's own step, handed to this machine's bash the way the forge's runner runs it
  // (`bash -e`), against a local site: only the site's address is swapped for the loopback.
  console.log("\n── Ce que fait un passage, joue pour de vrai (le bash et le curl de ce poste) ──");
  {
    /** The script of the automation's step: the block under `run: |`, as the forge reads it. */
    const stepOf = (text) => {
      const lines = text.split("\n");
      const at = lines.findIndex((l) => /^\s*run: \|$/.test(l));
      const indent = /^ */.exec(lines[at + 1])[0].length;
      const body = [];
      for (const l of lines.slice(at + 1)) {
        if (l.trim() !== "" && /^ */.exec(l)[0].length < indent) break;
        body.push(l.slice(indent));
      }
      return body.join("\n");
    };
    const calls = [];
    const elsewhere = [];
    const other = createServer((req, res) => {
      elsewhere.push({ authorization: req.headers.authorization ?? null });
      res.writeHead(req.headers.authorization ? 200 : 401).end("{}");
    });
    await new Promise((ok) => other.listen(0, "127.0.0.1", ok));
    const server = createServer((req, res) => {
      calls.push({ method: req.method, path: req.url, authorization: req.headers.authorization ?? null, agent: req.headers["user-agent"] ?? null, type: req.headers["content-type"] ?? null, length: req.headers["content-length"] ?? null });
      if (req.url === "/api/cron/ok") res.writeHead(200).end("{}");
      else if (req.url === "/api/cron/barre") res.writeHead(308, { location: "/api/cron/ok" }).end();
      else if (req.url === "/api/cron/ailleurs") res.writeHead(308, { location: `http://localhost:${other.address().port}/api/cron/ok` }).end();
      else res.writeHead(401).end("{}");
    });
    await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
    const base = `http://127.0.0.1:${server.address().port}`;
    const close = (s) =>
      new Promise((ok) => {
        if (!s.listening) return ok();
        s.closeAllConnections?.();
        s.close(() => ok());
      });
    const play = (task, secret) =>
      new Promise((done) => {
        const script = stepOf(gh.taskText({ task, schedule: "0 8 * * *", url: `https://vitrine.example/api/cron/${task}` })).replaceAll("https://vitrine.example", base);
        const env = { ...process.env, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost", CRON_SECRET: secret };
        if (secret === undefined) delete env.CRON_SECRET;
        let child;
        try {
          child = spawn("bash", ["-e", "-c", script], { env, stdio: ["ignore", "pipe", "pipe"] });
        } catch {
          done({ missing: true });
          return;
        }
        let out = "";
        let err = "";
        child.stdout.on("data", (c) => (out += c));
        child.stderr.on("data", (c) => (err += c));
        child.on("error", () => done({ missing: true }));
        child.on("close", (code) => done({ code, out, err }));
      });
    // A secret made of everything a quoting could get wrong.
    const TRICKY = ["s3cret", '"entre-guillemets"', String.fromCharCode(92), "back$lash", "%s", "100%", "'simple'", `${String.fromCharCode(96)}tick${String.fromCharCode(96)}`].join(" ");
    try {
      let r = await play("ok", TRICKY);
      if (r.missing || /curl: (?:command )?not found/.test(r.err ?? "")) {
        console.log("     (ni bash ni curl sur ce poste : le passage d'une tache n'est pas joue pour de vrai ici)");
      } else {
        check("le site repond 200 : le passage reussit", r.code === 0 && !/::error::/.test(r.out), JSON.stringify(r));
        check("... il a recu UN appel POST, avec le secret tel quel, quoi qu'il contienne", calls.length === 1 && calls[0].method === "POST" && calls[0].path === "/api/cron/ok" && calls[0].authorization === `Bearer ${TRICKY}`, JSON.stringify(calls));
        check("... le meme appel que celui des autres horloges : un POST vide, sous le meme agent", calls[0]?.agent === "hypervibe-jobs/1.0" && calls[0]?.type === "application/json" && calls[0]?.length === "0", JSON.stringify(calls));
        check("... et le secret n'est ecrit nulle part dans ce que le passage affiche", !`${r.out}${r.err}`.includes("s3cret"));
        calls.length = 0;
        r = await play("refuse", "un-autre-secret");
        check("le site refuse (401) : le passage echoue, et dit le code par une ligne d'erreur", r.code === 1 && /::error::The site answered HTTP 401 on \/api\/cron\/refuse/.test(r.out) && calls.length === 1, JSON.stringify(r));
        calls.length = 0;
        r = await play("barre", TRICKY);
        check("une redirection sur la meme adresse est suivie (un site qui ajoute une barre finale), en POST, avec le secret", r.code === 0 && calls.length === 2 && calls[1].path === "/api/cron/ok" && calls.every((s) => s.method === "POST" && s.authorization === `Bearer ${TRICKY}`), JSON.stringify({ r, calls }));
        calls.length = 0;
        r = await play("ailleurs", TRICKY);
        check("une redirection vers une autre adresse : le secret ne lui est jamais presente, et le passage echoue", r.code === 1 && calls.length === 1 && elsewhere.length === 1 && elsewhere[0].authorization === null, JSON.stringify({ r, calls, elsewhere }));
        calls.length = 0;
        r = await play("ok", undefined);
        check("sans secret : le passage echoue avant tout appel, et dit pourquoi", r.code === 1 && /::error::This repository has no CRON_SECRET/.test(r.out) && calls.length === 0, JSON.stringify({ r, calls }));
        r = await play("ok", "");
        check("... un secret vide aussi", r.code === 1 && /has no CRON_SECRET/.test(r.out) && calls.length === 0, JSON.stringify({ r, calls }));
        await close(server);
        r = await play("ok", TRICKY);
        check("un site injoignable : le passage echoue, et dit que le site n'a pas repondu", r.code === 1 && /::error::The site did not answer/.test(r.out), JSON.stringify(r));
      }
    } finally {
      await close(server);
      await close(other);
    }
  }

  // ── The repository, read ───────────────────────────────────────────────────
  console.log("\n── Le depot, lu ──");
  {
    world({ repo: { private: false } });
    let r = await attempt(() => gh.repository(REPO));
    check("sa branche par defaut et sa visibilite se lisent a la forge", r.result?.defaultBranch === "principal" && r.result?.private === false, JSON.stringify(r.result ?? r.error?.message));
    world({ repo: { visibilityUnsaid: true } });
    r = await attempt(() => gh.repository(REPO));
    check("un depot dont la forge ne dit pas la visibilite : elle est inconnue (null), jamais devinee (C19)", r.result?.private === null, JSON.stringify(r.result ?? r.error?.message));
    world({ readable: false });
    r = await attempt(() => gh.repository(REPO));
    check("un depot illisible est une erreur, jamais un depot absent", r.error instanceof ProviderError && r.error.code === EXIT.ERROR, r.error?.message);
    world({});
    r = await attempt(() => gh.repository("org/inconnu"));
    check("un depot que la forge ne connait pas : dit absent (4), apres une lecture reussie", r.error instanceof ProviderError && r.error.code === EXIT.NOT_FOUND);
  }

  // ── The scheduled tasks of the default branch ──────────────────────────────
  console.log("\n── Les taches planifiees de la branche par defaut ──");
  {
    const text = markShipped(gh.taskText(JOB));
    world({
      files: { [FILE]: text, ".github/workflows/deploy.yml": "name: Deploy\n", ".github/workflows/cron-hebdo.yml": EARLIER, ".github/workflows/cron-vide.yml": "name: Vide\non:\n  push:\n", ".github/workflows/cron-endormie.yml": gh.taskText({ ...JOB, task: "endormie", url: "https://vitrine.example/api/cron/endormie" }), ".github/workflows/cron-nouvelle.yml": gh.taskText({ ...JOB, task: "nouvelle", url: "https://vitrine.example/api/cron/nouvelle" }) },
      workflows: {
        "cron-digest.yml": { state: "active", createdAt: "2026-09-20T10:00:00Z", updatedAt: "2026-09-28T07:15:00Z" },
        "cron-hebdo.yml": { state: "disabled_manually" },
        "cron-endormie.yml": { state: "disabled_inactivity" },
        "deploy.yml": { state: "active" },
      },
    });
    let r = await attempt(() => gh.scheduledTasks(REPO));
    const byTask = Object.fromEntries((r.result ?? []).map((t) => [t.task, t]));
    check("seules les taches planifiees sont listees, chacune avec son texte tel qu'il est sur la branche par defaut", Object.keys(byTask).sort().join() === "digest,endormie,hebdo,nouvelle" && byTask.digest?.text === text && byTask.digest?.path === FILE, JSON.stringify(r.result?.map((t) => t.task) ?? r.error?.message));
    check("... leur etat dans les mots du contrat : active, mise en pause par une personne, endormie par la forge", byTask.digest?.state === "active" && byTask.hebdo?.state === "paused" && byTask.endormie?.state === "asleep", JSON.stringify(r.result?.map((t) => [t.task, t.state])));
    check("... une tache que la forge ne connait pas encore (tout juste poussee) : inconnue, sans mot de la forge", byTask.nouvelle?.state === "unknown" && byTask.nouvelle?.detail === null);
    check("... et depuis quand la forge la connait, quand elle a change pour la derniere fois", byTask.digest?.createdAt === "2026-09-20T10:00:00Z" && byTask.digest?.updatedAt === "2026-09-28T07:15:00Z");
    r = await attempt(() => gh.task(REPO, "digest"));
    check("une tache se lit seule, de la meme facon", r.result?.state === "active" && r.result?.text === text, JSON.stringify(r.result ?? r.error?.message));
    r = await attempt(() => gh.task(REPO, "retiree"));
    check("une tache qui n'est pas sur la branche par defaut : rien (null), apres une lecture reussie", r.result === null && !r.error);
    world({});
    r = await attempt(() => gh.scheduledTasks(REPO));
    check("un depot sans aucun automatisme n'a aucune tache planifiee", Array.isArray(r.result) && r.result.length === 0, r.error?.message);
    world({ files: { [FILE]: text }, workflows: { "cron-digest.yml": { state: "active" } }, fail: { [`GET repos/${REPO}/contents`]: 500 } });
    r = await attempt(() => gh.scheduledTasks(REPO));
    const one = await attempt(() => gh.task(REPO, "digest"));
    check("une lecture ratee est une erreur, jamais une liste vide ni une tache absente (regle 4)", r.error instanceof ProviderError && one.error instanceof ProviderError, `${r.error?.message} / ${one.error?.message}`);
    world({ files: { [FILE]: text }, workflows: { "cron-digest.yml": { state: "active" } }, fail: { [`GET repos/${REPO}/actions`]: 500 } });
    r = await attempt(() => gh.task(REPO, "digest"));
    const runs = await attempt(() => gh.taskRuns(REPO, "digest"));
    check("... un etat ou des passages illisibles aussi", r.error instanceof ProviderError && runs.error instanceof ProviderError);
  }

  // ── Its runs, a run by hand, sleep ─────────────────────────────────────────
  console.log("\n── Ses passages, un lancement a la main, la mise en sommeil ──");
  {
    const text = markShipped(gh.taskText(JOB));
    // A scheduled run is created on the hour and starts when the forge gets to it: its real hour is
    // when it started.
    const run = (id, event, at, status, conclusion) => ({ id, workflow: "cron-digest.yml", event, status, conclusion, head_sha: "c0", head_branch: "principal", run_attempt: 1, created_at: `${at.slice(0, 14)}00:00Z`, run_started_at: at });
    world({
      files: { [FILE]: text },
      workflows: { "cron-digest.yml": { state: "active" } },
      runs: [run(1, "schedule", "2026-09-29T08:02:00Z", "in_progress", null), run(2, "schedule", "2026-09-30T08:31:00Z", "completed", "failure"), run(3, "workflow_dispatch", "2026-10-01T07:00:00Z", "completed", "failure"), run(4, "schedule", "2026-10-01T08:04:12Z", "completed", "success")],
    });
    let r = await attempt(() => gh.taskRuns(REPO, "digest", { limit: 5 }));
    check("les passages que la forge a lances d'elle-meme : leur heure reelle, et leur issue, du plus recent au plus ancien", r.result?.length === 3 && r.result[0].at === "2026-10-01T08:04:12Z" && r.result[0].ok === true && r.result[1].ok === false && r.result[2].ok === null, JSON.stringify(r.result ?? r.error?.message));
    check("... demandes a la forge comme des passages planifies, jamais comme tous les passages", seen().calls.at(-1).args.some((a) => /event=schedule/.test(a)));
    r = await attempt(() => gh.taskRuns(REPO, "digest", { anyStart: true }));
    check("... et, quand on le demande, tous ses passages, ceux lances a la main compris", r.result?.length === 4 && r.result[1].at === "2026-10-01T07:00:00Z" && !seen().calls.at(-1).args.some((a) => /event=schedule/.test(a)), JSON.stringify(r.result ?? r.error?.message));

    world({ files: { [FILE]: text }, workflows: { "cron-digest.yml": { state: "active" } } });
    r = await attempt(() => gh.runTask(REPO, "digest"));
    const started = seen().repos[REPO].runs.at(-1);
    check("un lancement a la main : CE passage, par l'identifiant que la forge rend (C8), sur la branche par defaut", r.result?.id === String(started?.id) && started?.workflow === "cron-digest.yml" && started?.head_branch === "principal" && started?.event === "workflow_dispatch", JSON.stringify(r.result ?? r.error?.message));
    check("... lance sans aucune valeur", JSON.stringify(started?.inputs ?? {}) === "{}");
    const end = await attempt(() => gh.waitRun(REPO, r.result?.id, { timeoutSeconds: 5 }));
    check("... et suivi jusqu'au bout : son issue", end.result?.state === "success" && end.result?.id === r.result?.id, JSON.stringify(end.result ?? end.error?.message));
    world({ files: { [FILE]: text }, workflows: { "cron-digest.yml": { state: "active" } }, conclusion: "failure", failedLog: "call\tCall /api/cron/digest\t##[error]The site answered HTTP 401 on /api/cron/digest.\ncall\tCall /api/cron/digest\t##[error]Process completed with exit code 1.\n" });
    r = await attempt(async () => gh.waitRun(REPO, (await gh.runTask(REPO, "digest")).id, { timeoutSeconds: 5 }));
    check("un passage en echec le dit avec ses propres mots, pas avec la ligne de la forge", r.result?.state === "failed" && /HTTP 401/.test(r.result?.reason ?? ""), JSON.stringify(r.result ?? r.error?.message));
    world({ files: { [FILE]: text }, workflows: { "cron-digest.yml": { state: "active" } } });
    r = await attempt(() => gh.runTask(REPO, "absente"));
    check("une tache que la forge ne connait pas ne se lance pas : une erreur, rien de demarre", r.error instanceof ProviderError && seen().repos[REPO].runs.length === 0, r.error?.message);

    r = await attempt(() => gh.setTaskEnabled(REPO, "digest", false));
    const asleep = await gh.task(REPO, "digest");
    const awake = await attempt(() => gh.setTaskEnabled(REPO, "digest", true));
    check("une tache se met en pause et se reveille, et la forge le montre", r.result?.enabled === false && asleep?.state === "paused" && awake.result?.enabled === true && (await gh.task(REPO, "digest"))?.state === "active", JSON.stringify({ r: r.result ?? r.error?.message, asleep: asleep?.state }));
    world({ files: { [FILE]: text }, workflows: { "cron-digest.yml": { state: "active" } }, lost: [`PUT repos/${REPO}/actions/workflows`] });
    r = await attempt(() => gh.setTaskEnabled(REPO, "digest", false));
    check("... une pause acceptee et jamais appliquee : ce que la forge montre, relu, jamais la demande renvoyee (regle 9)", r.result?.enabled === true, JSON.stringify(r.result ?? r.error?.message));
    r = await attempt(() => gh.setTaskEnabled(REPO, "absente", false));
    check("... une tache absente : une erreur dite", r.error instanceof ProviderError);
    check("la page ou se lisent les passages d'un depot, et ceux d'une tache", gh.tasksPage(REPO) === "https://github.com/org/vitrine/actions" && gh.tasksPage(REPO, "digest") === "https://github.com/org/vitrine/actions/workflows/cron-digest.yml");
  }

  // ── The right to write an automation (C11) ─────────────────────────────────
  console.log("\n── Le droit d'ecrire un automatisme (C11) ──");
  {
    world({ scopes: "repo, workflow, read:org" });
    check("une cle qui dit tenir la portee des automatismes : oui", (await gh.mayWriteAutomations()) === true);
    world({ scopes: "repo, read:org" });
    check("une cle qui dit ses portees, sans celle des automatismes : non", (await gh.mayWriteAutomations()) === false);
    world({});
    check("une cle qui ne dit pas ses portees (une cle a grain fin) : on ne sait pas (null), jamais devine", (await gh.mayWriteAutomations()) === null);
    world({ me: null });
    check("une forge injoignable ou une connexion refusee : on ne sait pas (null)", (await gh.mayWriteAutomations()) === null);
  }
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) process.exit(1);
