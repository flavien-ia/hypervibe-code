#!/usr/bin/env node
// test-forge-export.mjs - The weekly export of a project's database, as the forge's MODULES keep it
// (the verbs of the export, scripts/forge/contract.mjs, lot 7, step 6): what scripts/db/export.mjs
// relies on. Against the stand-in of GitHub's command line (fixtures/fake-github.mjs) for what
// reads the forge; GitLab's reads are held by test-forge-gitlab.mjs. No network, no account.
//
// An export is ONE scheduled automation in the project's repository, that runs a script carried
// next to it. What it holds, at every forge: every value that lands in the automation is checked
// before it is written (the forge RUNS that file); it starts on its schedule or by hand, never on a
// push; it runs the script it was given, from the repository's scripts folder, installing nothing;
// it hands over the secrets it was given, and no other; it reads itself back, nothing guessed;
// another automation is not an export. At GitHub: its state, its runs, THIS run by hand.

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFakeState } from "./fixtures/fake-state.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const WORK = mkdtempSync(join(tmpdir(), "hv-forge-export-"));
const STATE = join(WORK, "github.json");
process.env.HYPERVIBE_GH_BIN = join(HERE, "fixtures", "fake-github.mjs");
process.env.FAKE_GITHUB_STATE = STATE;
process.env.HYPERVIBE_FORGE_APPEAR_MS = "0";
process.env.HYPERVIBE_FORGE_POLL_MS = "0";
for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "HV_GITHUB_TOKEN", "HV_GITHUB_ACCOUNT"]) delete process.env[name];
const load = (...p) => import(pathToFileURL(join(SCRIPTS, ...p)).href);
const gh = await load("forge", "providers", "github", "index.mjs");
const gl = await load("forge", "providers", "gitlab", "index.mjs");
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

const WANTED = { schedule: "0 3 * * 1", timezone: null, script: "db-export.mjs", env: ["DB_EXPORT_URL", "DB_EXPORT_S3_BUCKET", "DB_EXPORT_S3_SECRET"] };
const VERBS = ["exportPath", "exportText", "readExport", "exportAutomation", "exportRuns", "runExport", "exportPage"];
const FORGES = [
  { name: "GitHub", mod: gh, workflows: ".github/workflows", scripts: ".github/scripts" },
  { name: "GitLab", mod: gl, workflows: ".gitlab/ci", scripts: ".gitlab/scripts" },
];

try {
  for (const { name, mod, workflows, scripts } of FORGES) {
    console.log(`── L'automatisme de l'export chez ${name} ──`);
    check(`${name} : chaque verbe de l'export est au contrat (facultatif), et le module les porte tous`, VERBS.every((v) => MANAGEMENT.optional.includes(v) && typeof mod[v] === "function"), VERBS.filter((v) => typeof mod[v] !== "function").join(", "));
    const text = mod.exportText(WANTED);
    const code = text.split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n");
    check(`${name} : son fichier, un seul par dépôt, dans le dossier des automatismes`, mod.exportPath() === `${workflows}/db-export.yml`, mod.exportPath());
    check(`${name} : rien de son gabarit n'y reste`, !/\{\{[A-Z_]+\}\}/.test(text), text.match(/\{\{[A-Z_]+\}\}/)?.[0]);
    check(`${name} : il lance le script qu'on lui donne, depuis le dossier des scripts du dépôt, sans argument`, new RegExp(`^\\s*(?:run: |- )node ${scripts.replace(/\./g, "\\.")}/db-export\\.mjs$`, "m").test(text), text.match(/node .*/)?.[0]);
    check(`${name} : il ne se lance jamais à un envoi ni à une demande de fusion`, !/^\s*(?:push|pull_request|pull_request_target|merge_request_event)\s*:/m.test(code) && !/CI_PIPELINE_SOURCE == "(?:push|merge_request_event)"/.test(code));
    check(`${name} : un export à la fois, qui n'en annule jamais un autre, et qui ne dure pas sans fin`, /(?:group: db-export\n\s+cancel-in-progress: false|resource_group: db-export)/.test(text) && /(?:timeout-minutes: \d+|timeout: \d+ minutes)/.test(code));
    const read = mod.readExport(text);
    check(`${name} : il se relit, rien de deviné : son horaire, son fuseau, son script, ses secrets`, JSON.stringify(read) === JSON.stringify(WANTED), JSON.stringify(read));
    const zoned = mod.readExport(mod.exportText({ ...WANTED, timezone: "Europe/Paris", schedule: "30 2 * * 0" }));
    check(`${name} : ... un fuseau et un autre horaire aussi`, zoned?.timezone === "Europe/Paris" && zoned?.schedule === "30 2 * * 0", JSON.stringify(zoned));
    const marked = markShipped(text);
    check(`${name} : ce que le harnais écrit porte sa marque, qui ne gêne pas la relecture`, untouchedShipped(marked) && mod.readExport(marked)?.script === "db-export.mjs" && !untouchedShipped(marked.replace("0 3 * * 1", "0 4 * * 1")));
    check(`${name} : un automatisme qui n'est pas un export n'en est pas un`, mod.readExport("name: Deploy\non:\n  push:\n") === null && mod.readExport(mod.taskText({ task: "digest", schedule: "0 8 * * *", url: "https://vitrine.example/api/cron/digest" })) === null && mod.readExport("") === null);
    const watch = mod.watchText({ provider: "scaleway-jobs", space: "espace-1", id: "fr-par", everySeconds: 10800, notifies: "admin-de-recette" });
    check(`${name} : ... ni le veilleur de l'horloge, qui lance pourtant lui aussi un script du dossier`, mod.readExport(watch) === null && mod.readExport(markShipped(watch)) === null);

    // Every value lands in a file the forge runs: checked before it is written.
    const refused = [
      [{ ...WANTED, schedule: "chaque lundi" }, "un horaire qui n'en est pas un"],
      [{ ...WANTED, schedule: '0 3 * * 1"\n    - cron: "* * * * *' }, "un horaire qui en cache un autre"],
      [{ ...WANTED, timezone: 'Europe/Paris"\n  push:' }, "un fuseau qui cache un déclencheur"],
      [{ ...WANTED, script: "../db-export.mjs" }, "un script hors du dossier des scripts"],
      [{ ...WANTED, script: "db export.mjs" }, "un script avec un blanc"],
      [{ ...WANTED, script: "db-export.sh" }, "un script qui n'est pas un module"],
      [{ ...WANTED, script: undefined }, "aucun script"],
      [{ ...WANTED, env: [] }, "aucun secret"],
      [{ ...WANTED, env: "DB_EXPORT_URL" }, "des secrets qui ne sont pas une liste"],
      [{ ...WANTED, env: ["db_export_url"] }, "un secret en minuscules"],
      [{ ...WANTED, env: ["DB_EXPORT_URL", "DB_EXPORT_URL"] }, "un secret deux fois"],
      [{ ...WANTED, env: ["DB_EXPORT_URL }}\n  run: x"] }, "un secret qui cache une commande"],
      [{ ...WANTED, env: ["${{ github.token }}"] }, "un secret qui lit la clé du passage"],
      [{ ...WANTED, env: Array.from({ length: 13 }, (_, i) => `S${i}`) }, "des secrets sans fin"],
    ];
    const passed = refused.filter(([w]) => !(throws(() => mod.exportText(w)) instanceof ProviderError)).map(([, what]) => what);
    check(`${name} : chaque valeur est vérifiée avant d'être écrite dans un fichier que la forge exécute`, passed.length === 0, passed.join(" | "));
  }

  console.log("\n── Les secrets que l'export lit, chez GitHub ──");
  {
    const text = gh.exportText(WANTED);
    const code = text.split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n");
    const handed = [...code.matchAll(/^\s*([A-Z][A-Z0-9_]*): \$\{\{ secrets\.([A-Z][A-Z0-9_]*) \}\}$/gm)].map((m) => `${m[1]}=${m[2]}`);
    check("chaque secret nommé est donné au script sous son propre nom, et aucun autre", JSON.stringify(handed) === JSON.stringify(WANTED.env.map((n) => `${n}=${n}`)) && (code.match(/secrets\./g) ?? []).length === WANTED.env.length, handed.join(" "));
    check("ses droits sur la forge : lire le dépôt, rien d'autre", /^permissions:\n {2}contents: read\n\n/m.test(text) && !/:\s*write\b/.test(code));
    check("il n'installe rien : la seule action qu'il appelle récupère le dépôt, sans y laisser la clé du passage", (code.match(/\buses:/g) ?? []).length === 1 && /^\s*- uses: actions\/checkout@v\d+$/m.test(code) && /persist-credentials: false/.test(code));
    check("il se lance sur sa planification et à la main", /^\s*- cron: "0 3 \* \* 1"$/m.test(text) && /^\s*workflow_dispatch:$/m.test(text));
    check("... avec son fuseau, quand on lui en donne un", /^\s*- cron: "0 3 \* \* 1"\n\s+timezone: "Europe\/Paris"$/m.test(gh.exportText({ ...WANTED, timezone: "Europe/Paris" })));
  }

  console.log("\n── Les variables que l'export lit, chez GitLab ──");
  {
    const text = gl.exportText(WANTED);
    check("chaque variable lue est nommée, pour être relue (GitLab les donne d'elles-mêmes à la tâche)", JSON.stringify([...text.matchAll(/^#\s+reads:\s*(\S+)$/gm)].map((m) => m[1])) === JSON.stringify(WANTED.env));
    check("il se lance par sa planification ou par le harnais, nommé par son entrée", /\$CI_PIPELINE_SOURCE == "schedule" \|\| \$CI_PIPELINE_SOURCE == "api"\) && \$HV_AUTOMATION == "db-export\.yml"/.test(text));
    check("son horaire est écrit pour être relu : GitLab garde la planification à part", /^#\s+schedule: "0 3 \* \* 1"$/m.test(text) && /^#\s+\(in UTC\)$/m.test(text));
    check("une image qui porte Node, et rien d'installé", /^\s+image: node:\d+/m.test(text) && !/apt-get|apk add|npm (?:i|install)|pnpm/.test(text));
  }

  console.log("\n── Son automatisme, ses passages, un passage à la main (GitHub) ──");
  {
    const REPO = "atelier/vitrine";
    const FILE = gh.exportPath();
    const name = "db-export.yml";
    const text = markShipped(gh.exportText(WANTED));
    const world = ({ files = {}, workflows = {}, runs = [], ...rest } = {}) => {
      const contents = Object.fromEntries(Object.entries(files).map(([p, c], i) => [p, { content: c, sha: `s${i}` }]));
      writeFileSync(STATE, JSON.stringify({ me: "alice", accounts: { alice: { type: "User" }, atelier: { type: "Organization" } }, repos: { [REPO]: { private: true, default_branch: "main", archived: false, description: null, branches: { main: ["c0"] }, tags: {}, files: { main: contents }, variables: {}, secrets: {}, collaborators: {}, invitations: [], pulls: [], workflows, runs, protection: {} } }, ...rest }));
    };
    const seen = () => readFakeState(STATE);
    world({ files: { [FILE]: text }, workflows: { [name]: { state: "active", createdAt: "2026-10-05T03:00:00Z", updatedAt: "2026-10-06T03:00:00Z" } } });
    let r = await attempt(() => gh.exportAutomation(REPO));
    check("son état, ses dates et son texte, tels que la forge les montre", r.result?.state === "active" && r.result.createdAt === "2026-10-05T03:00:00Z" && gh.readExport(r.result.text)?.script === "db-export.mjs", JSON.stringify(r.result ?? r.error?.message));
    world({ files: { [FILE]: text }, workflows: { [name]: { state: "disabled_inactivity" } } });
    check("... endormi par la forge : dit dans les mots du contrat", (await gh.exportAutomation(REPO))?.state === "asleep");
    world({});
    r = await attempt(() => gh.exportAutomation(REPO));
    check("pas d'export dans le dépôt : rien (null), après une lecture réussie", r.result === null && !r.error, r.error?.message);
    world({ files: { [FILE]: text }, workflows: { [name]: { state: "active" } }, fail: { [`GET repos/${REPO}/actions`]: 500 } });
    r = await attempt(() => gh.exportAutomation(REPO));
    check("une lecture ratée est une erreur, jamais un export inconnu (règle 4)", r.error instanceof ProviderError, JSON.stringify(r.result ?? r.error?.message));
    const run = (id, event, at, conclusion) => ({ id, workflow: name, event, status: "completed", conclusion, head_sha: "c0", head_branch: "main", run_attempt: 1, created_at: `${at.slice(0, 14)}00:00Z`, run_started_at: at });
    world({ files: { [FILE]: text }, workflows: { [name]: { state: "active" } }, runs: [run(1, "schedule", "2026-10-12T03:04:00Z", "success"), run(2, "workflow_dispatch", "2026-10-12T09:00:00Z", "failure")] });
    const own = await gh.exportRuns(REPO, { limit: 5 });
    const any = await gh.exportRuns(REPO, { limit: 5, anyStart: true });
    check("ses passages planifiés, à leur heure réelle, ou tous quand on les demande", own.length === 1 && own[0].ok === true && own[0].at === "2026-10-12T03:04:00Z" && any.length === 2, JSON.stringify({ own, any }));
    world({ files: { [FILE]: text }, workflows: { [name]: { state: "active" } } });
    r = await attempt(() => gh.runExport(REPO));
    const started = seen().repos[REPO].runs.at(-1);
    const end = await attempt(() => gh.waitRun(REPO, r.result?.id, { timeoutSeconds: 5 }));
    check("un export lancé à la main : CE passage, par l'identifiant que la forge rend, suivi jusqu'au bout", r.result?.id === String(started?.id) && started?.workflow === name && end.result?.state === "success", JSON.stringify(r.result ?? r.error?.message));
    check("la page où se lisent ses passages : celle de SON automatisme", gh.exportPage(REPO) === `https://github.com/${REPO}/actions/workflows/${name}`);
    check("aucune valeur refusée n'a fait appeler la forge", (seen().calls ?? []).every((c) => !String(c.args).includes("$(")));
    void EXIT;
  }
} catch (e) {
  check("la recette va jusqu'au bout", false, e?.stack ?? e);
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) {
  console.error(`${failures} ECHEC(S)`);
  process.exit(1);
}
