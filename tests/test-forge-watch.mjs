#!/usr/bin/env node
// test-forge-watch.mjs - A clock's watch, as the forge's MODULE keeps it (the verbs of the watch,
// scripts/forge/contract.mjs, lot 7, 5d): what scripts/clock/watch.mjs relies on. Against the
// stand-in of the forge's command line as the module uses it (fixtures/fake-github.mjs): no network,
// no repository, no account.
//
// A watch is ONE scheduled automation, in a private repository of its own, that runs the clock
// module's script with a key that can only read. What it holds: every value that lands in the
// automation is checked before it is written (the forge RUNS that file); the automation hands the
// key to the script's step and to nothing else; what it watches is read back from the automation
// itself; a repository is created private, by a name that is one, or not at all; a file is written
// by ONE call whose body is on the standard input; a run by hand is THIS run; the forge is told who
// to warn, and what it shows is read back; a read that fails is an error, never an absence (rule 4).

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFakeState } from "./fixtures/fake-state.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const WORK = mkdtempSync(join(tmpdir(), "hv-forge-watch-"));
const STATE = join(WORK, "github.json");
process.env.HYPERVIBE_GH_BIN = join(HERE, "fixtures", "fake-github.mjs");
process.env.FAKE_GITHUB_STATE = STATE;
process.env.HYPERVIBE_FORGE_APPEAR_MS = "0";
process.env.HYPERVIBE_FORGE_POLL_MS = "0";
for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "HV_GITHUB_TOKEN", "HV_GITHUB_ACCOUNT"]) delete process.env[name];
const load = (...p) => import(pathToFileURL(join(SCRIPTS, ...p)).href);
const gh = await load("forge", "providers", "github", "index.mjs");
const { markShipped, untouchedShipped, MANAGEMENT } = await load("forge", "contract.mjs");
const contract = await load("clock", "contract.mjs");
const { EXIT, ProviderError } = await load("stack", "contract.mjs");
gh.configure({ credential: () => null, identity: "session", options: {} });
/** What the watch is at this forge, as its module says it (an empty one when it says nothing:
 *  every check below then fails by its name, none of them by a crash). */
const W = gh.meta.watch ?? {};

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

const REPO = "atelier/hypervibe-clock-watch";
const WATCHED = { provider: "scaleway-jobs", space: "11111111-2222-4333-8444-555555555555", id: "fr-par", everySeconds: 10800, notifies: "admin-de-recette" };
const FILE = gh.watchPath();
/** The account and its watch's repository, as the stand-in keeps them. */
function world({ repo, files = {}, workflows = {}, runs = [], ...rest } = {}) {
  const contents = Object.fromEntries(Object.entries(files).map(([p, c], i) => [p, { content: c, sha: `s${i}` }]));
  const state = {
    me: "alice",
    accounts: { alice: { type: "User" }, atelier: { type: "Organization" } },
    repos: repo === null ? {} : { [REPO]: { private: true, default_branch: "main", archived: false, description: null, branches: { main: ["c0"] }, tags: {}, files: { main: contents }, variables: {}, secrets: {}, collaborators: {}, invitations: [], pulls: [], workflows, runs, protection: {}, ...(repo ?? {}) } },
    ...rest,
  };
  writeFileSync(STATE, JSON.stringify(state));
}
const seen = () => readFakeState(STATE);

try {
  // ── What the watch is at this forge ────────────────────────────────────────
  console.log("── Ce qu'est un veilleur chez cette forge ──");
  {
    const w = W;
    check("ce qu'est le veilleur chez cette forge : dit par son module, a un seul endroit", typeof gh.meta.watch === "object" && gh.meta.watch !== null);
    check("chaque verbe du veilleur est au contrat (facultatif), et le module les porte tous", ["watchPath", "watchText", "readWatch", "watchAutomation", "watchRuns", "runWatch", "notifyMe", "secretsPage", "watchPage"].every((v) => MANAGEMENT.optional.includes(v) && typeof gh[v] === "function"));
    check("le depot d'un veilleur a un nom par defaut, et une description qui dit ce qu'il est", /^[a-z0-9-]+$/.test(w.repository) && String(w.description ?? "").length > 40);
    check("qui la forge previent d'un echec, et ou la personne le regle : dits", typeof w.notifies === "string" && /^https:\/\//.test(w.notificationsPage) && typeof w.notificationsSetting === "string" && typeof w.writeRight === "string");
    check("la page ou une personne pose un secret a la main", gh.secretsPage(REPO) === `https://github.com/${REPO}/settings/secrets/actions`);
    check("la page ou se lisent ses passages, et ce qu'ils ont affiche : celle de SON automatisme", gh.watchPage(REPO) === `https://github.com/${REPO}/actions/workflows/clock-watch.yml`, gh.watchPage(REPO));
  }

  // ── The automation of a watch ──────────────────────────────────────────────
  console.log("\n── L'automatisme d'un veilleur ──");
  {
    const text = gh.watchText(WATCHED);
    const code = text.split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n");
    check("son fichier : un seul par depot, dans le dossier des automatismes", FILE === ".github/workflows/clock-watch.yml" && W.file === "clock-watch.yml");
    check("il porte sa planification par defaut, hors de l'heure pile, et se lance aussi a la main", /^\s*- cron: "17 \*\/3 \* \* \*"$/m.test(text) && /^\s*workflow_dispatch:$/m.test(text) && !/\{\{[A-Z_]+\}\}/.test(text), text.slice(0, 200));
    check("... ou celle qu'on lui donne", /- cron: "42 \* \* \* \*"/.test(gh.watchText({ ...WATCHED, schedule: "42 * * * *", everySeconds: 3600 })));
    check("il ne se lance ni a un push ni a une demande de fusion : ecrire dans le depot ne fait rien tourner", !/^\s*(?:push|pull_request|pull_request_target)\s*:/m.test(code));
    check("ses droits sur la forge : lire le depot et lire ses propres passages, rien d'autre", /^permissions:\n {2}contents: read\n {2}actions: read\n/m.test(text) && !/:\s*write\b/.test(code));
    check("il appelle le script du module, sous le nom que dit le contrat, sans argument", new RegExp(`^\\s*run: node \\.github/scripts/${contract.WATCH_SCRIPT.replace(".", "\\.")}$`, "m").test(text));
    check("... et lui donne ce que le contrat nomme, et rien d'autre de l'horloge", Object.values(contract.WATCH_ENV).every((name) => new RegExp(`^\\s*${name}:`, "m").test(text)) && W.secret === contract.WATCH_ENV.token);
    // The key: one secret of the repository, handed to the step that reads the clock, to no other.
    const steps = text.split(/\n {6}- /).slice(1);
    const withKey = steps.filter((s) => s.includes("secrets."));
    check("la cle : UN secret du depot, donne a l'etape qui lit l'horloge, a aucune autre", (text.match(/secrets\./g) ?? []).length === 1 && withKey.length === 1 && withKey[0].includes(`${contract.WATCH_ENV.token}: \${{ secrets.${W.secret} }}`) && withKey[0].includes(contract.WATCH_SCRIPT), JSON.stringify(withKey));
    const previous = steps.find((s) => s.includes("gh api")) ?? "";
    check("l'heure du passage precedent est lue a la forge, avec la cle du passage lui-meme, jamais celle de l'horloge", previous.includes("GH_TOKEN: ${{ github.token }}") && !previous.includes("secrets.") && previous.includes(`workflows/${W.file}/runs`) && previous.includes("run_started_at"), previous);
    check("... et une lecture ratee ne fait pas echouer le veilleur : le script regarde alors un intervalle en arriere", /\|\| true\)/.test(previous) && previous.includes('>> "$GITHUB_OUTPUT"'));
    check("un veilleur a la fois, et un veilleur n'en annule jamais un autre", /concurrency:\n\s+group: clock-watch\n\s+cancel-in-progress: false/.test(text));
    check("il n'installe rien : la seule action qu'il appelle recupere le depot", (code.match(/\buses:/g) ?? []).length === 1 && /^\s*- uses: actions\/checkout@v\d+$/m.test(code), code.match(/^.*\buses:.*$/gm)?.join(" | "));
    check("un passage ne dure jamais sans fin", /^\s*timeout-minutes: \d+$/m.test(code));

    const read = gh.readWatch(text);
    check("ce qu'il veille se relit dans l'automatisme lui-meme : l'horloge, son espace, son identifiant", read?.provider === "scaleway-jobs" && read?.space === WATCHED.space && read?.id === "fr-par", JSON.stringify(read));
    check("... sa planification, son intervalle, et le compte que la forge previent", read?.schedule === "17 */3 * * *" && read?.everySeconds === 10800 && read?.notifies === "admin-de-recette", JSON.stringify(read));
    const marked = markShipped(text);
    check("ce que le harnais ecrit porte sa marque, qui ne gene pas la relecture", untouchedShipped(marked) && gh.readWatch(marked)?.provider === "scaleway-jobs" && !untouchedShipped(marked.replace("fr-par", "nl-ams")));
    check("un automatisme qui n'est pas un veilleur n'en est pas un", gh.readWatch("name: Deploy\non:\n  push:\n    branches: [main]\n") === null && gh.readWatch(gh.taskText({ task: "digest", schedule: "0 8 * * *", url: "https://vitrine.example/api/cron/digest" })) === null);
    check("ce qu'un veilleur retouche ne montre plus n'est pas devine", gh.readWatch('env:\n  CLOCK_PROVIDER: "scaleway-jobs"\n')?.space === null && gh.readWatch('env:\n  CLOCK_PROVIDER: "scaleway-jobs"\n')?.schedule === null);

    // Every value lands in a file the forge runs: checked before it is written.
    const refused = [
      [{ ...WATCHED, provider: "Scaleway" }, "un nom de module mal forme"],
      [{ ...WATCHED, provider: 'x"\n  push:' }, "un nom de module qui cache un declencheur"],
      [{ ...WATCHED, space: 'abc"\n      CLOCK_TOKEN: "x' }, "un espace qui cache une variable"],
      [{ ...WATCHED, space: "$(whoami)" }, "un espace avec une substitution"],
      [{ ...WATCHED, space: "${{ secrets.CLOCK_TOKEN }}" }, "un espace qui lit un secret du depot"],
      [{ ...WATCHED, id: "fr par" }, "un identifiant avec un blanc"],
      [{ ...WATCHED, id: "" }, "un identifiant vide"],
      [{ ...WATCHED, id: "a".repeat(200) }, "un identifiant demesure"],
      [{ ...WATCHED, everySeconds: 60 }, "un intervalle plus court que le pas de la forge"],
      [{ ...WATCHED, everySeconds: "10800" }, "un intervalle qui n'est pas un nombre"],
      [{ ...WATCHED, notifies: "quelqu'un d'autre" }, "un compte qui n'en est pas un"],
      [{ ...WATCHED, notifies: undefined }, "aucun compte a prevenir"],
      [{ ...WATCHED, schedule: "17 */3 * * MON" }, "une planification avec un nom de jour"],
      [{ ...WATCHED, schedule: '17 */3 * * *"\n    - cron: "* * * * *' }, "une planification qui en cache une autre"],
    ];
    const passed = refused.filter(([w]) => !(throws(() => gh.watchText(w)) instanceof ProviderError)).map(([, what]) => what);
    check("chaque valeur est verifiee avant d'etre ecrite dans un fichier que la forge execute", passed.length === 0, passed.join(" | "));
  }

  // ── The watch's repository ─────────────────────────────────────────────────
  console.log("\n── Le depot d'un veilleur ──");
  {
    world({ repo: { private: true } });
    let r = await attempt(() => gh.repository(REPO));
    check("un depot que la forge montre : sa branche par defaut, et qu'il est prive", r.result?.defaultBranch === "main" && r.result?.private === true, JSON.stringify(r.result ?? r.error?.message));
    world({ repo: { private: false } });
    check("... ou qu'il est public", (await gh.repository(REPO))?.private === false);
    world({ repo: { visibilityUnsaid: true } });
    check("une visibilite que la forge ne dit pas : inconnue (null), jamais prise pour privee", (await gh.repository(REPO))?.private === null);
    world({ repo: { description: "le depot de quelqu'un" } });
    const described = (await gh.repository(REPO))?.description;
    world({});
    check("sa description se lit telle que la forge la donne, et n'est pas inventee quand elle n'en donne pas", described === "le depot de quelqu'un" && (await gh.repository(REPO))?.description === null);
    world({ repo: null });
    r = await attempt(() => gh.repository(REPO));
    check("un depot que la forge ne montre pas : absent (4), apres une lecture reussie", r.error?.code === EXIT.NOT_FOUND, r.error?.message);
    world({ readable: false });
    r = await attempt(() => gh.repository(REPO));
    check("un depot illisible est une erreur, jamais un depot absent (regle 4)", r.error instanceof ProviderError && r.error.code === EXIT.ERROR, r.error?.message);

    world({});
    r = await attempt(() => gh.createRepository({ owner: "atelier", name: "hypervibe-clock-watch", private: true, description: W.description }));
    check("un depot deja la est pris tel quel : rien n'est cree", r.result?.created === false && r.result?.repo?.private === true && !seen().calls.some((c) => c.args.includes("POST")), JSON.stringify(r.result ?? r.error?.message));
    world({ repo: null });
    r = await attempt(() => gh.createRepository({ owner: "atelier", name: "hypervibe-clock-watch", private: true, description: W.description }));
    const made = seen().repos[REPO];
    check("un depot absent est cree PRIVE, avec un premier commit, et relu a la forge", r.result?.created === true && r.result?.repo?.private === true && made?.private === true && (made?.branches?.main ?? []).length === 1, JSON.stringify(r.result ?? r.error?.message));
    check("... avec la description qui dit ce qu'il est, relue elle aussi : c'est a elle que le harnais reconnait un depot qu'il a cree", r.result?.repo?.description === W.description && (await gh.repository(REPO))?.description === W.description, JSON.stringify(r.result));
    world({ repo: null, fail: { "POST orgs/atelier/repos": 422 } });
    r = await attempt(() => gh.createRepository({ owner: "atelier", name: "hypervibe-clock-watch", private: true }));
    check("une creation refusee par la forge est une erreur, dite avec ses mots", r.error instanceof ProviderError && /422/.test(r.error.message), r.error?.message);
    world({ repo: null, lost: ["POST orgs/atelier/repos"] });
    r = await attempt(() => gh.createRepository({ owner: "atelier", name: "hypervibe-clock-watch", private: true }));
    check("une creation acceptee que la forge ne montre pas n'est jamais dite faite (regle 7)", r.error instanceof ProviderError && /never shown/.test(r.error.message), JSON.stringify(r.result ?? r.error?.message));
    world({ repo: null });
    const bad = [];
    for (const [owner, name] of [["", "hypervibe-clock-watch"], ["atelier", ""], ["atelier", "a b"], ["atelier", "x; rm -rf /"], ["..", "atelier"], ["atelier", "x/y"], ["atelier", ".."]]) {
      const e = (await attempt(() => gh.createRepository({ owner, name, private: true }))).error;
      if (!(e instanceof ProviderError)) bad.push(`${owner}/${name}`);
    }
    check("un nom qui n'est pas celui d'un depot est refuse avant tout appel a la forge", bad.length === 0 && (seen().calls ?? []).length === 0, `${bad.join(" | ")} ${JSON.stringify(seen().calls)}`);
  }

  // ── A file, read and written through the forge ─────────────────────────────
  console.log("\n── Un fichier, lu et ecrit par la forge ──");
  {
    const text = markShipped(gh.watchText(WATCHED));
    world({ files: { [FILE]: text } });
    let r = await attempt(() => gh.readFile(REPO, FILE));
    check("un fichier de la branche par defaut se lit avec ce qu'il faut pour le remplacer", r.result?.content === text && typeof r.result?.sha === "string" && r.result.sha.length > 0, JSON.stringify(r.result ?? r.error?.message).slice(0, 120));
    r = await attempt(() => gh.readFile(REPO, ".github/scripts/absent.mjs"));
    check("un fichier qui n'y est pas : rien (null), apres une lecture reussie", r.result === null && !r.error);
    world({ files: { [FILE]: text }, fail: { [`GET repos/${REPO}/contents`]: 500 } });
    r = await attempt(() => gh.readFile(REPO, FILE));
    check("une lecture ratee est une erreur, jamais un fichier absent (regle 4)", r.error instanceof ProviderError && r.error.code === EXIT.ERROR, r.error?.message);

    world({});
    const script = `// un script\n${"x".repeat(40000)}\nconsole.log("é à ç");\n`;
    r = await attempt(() => gh.putFile(REPO, ".github/scripts/clock-watch.mjs", script, { message: "clock watch: the script" }));
    const put = seen().calls.find((c) => c.args.includes("PUT"));
    check("un fichier s'ecrit par UN appel, son contenu sur l'entree standard, jamais en argument", !r.error && seen().repos[REPO].files.main[".github/scripts/clock-watch.mjs"]?.content === script && put?.args.includes("--input") && put.args.every((a) => a.length < 200) && typeof put.stdin === "string" && put.stdin.length > 40000, r.error?.message);
    const asked = seen().calls.length;
    r = await attempt(() => gh.putFile(REPO, ".github/scripts/sans-message.mjs", "x"));
    check("... sans message, rien n'est ecrit, ni meme demande a la forge", r.error instanceof ProviderError && seen().repos[REPO].files.main[".github/scripts/sans-message.mjs"] === undefined && seen().calls.length === asked);
    // Replacing a file names the one it replaces: the forge refuses otherwise.
    world({ files: { [FILE]: text } });
    const before = await gh.readFile(REPO, FILE);
    const next = markShipped(gh.watchText({ ...WATCHED, schedule: "42 */6 * * *", everySeconds: 21600 }));
    r = await attempt(() => gh.putFile(REPO, FILE, next, { message: "clock watch: its schedule", sha: before.sha }));
    check("un fichier se remplace en nommant celui qu'il remplace", !r.error && seen().repos[REPO].files.main[FILE]?.content === next, r.error?.message);
    r = await attempt(() => gh.putFile(REPO, FILE, text, { message: "clock watch: sans le nommer" }));
    check("... sans le nommer, la forge refuse, et rien ne change", r.error instanceof ProviderError && seen().repos[REPO].files.main[FILE]?.content === next, r.error?.message);
    world({ noWorkflowScope: true });
    r = await attempt(() => gh.putFile(REPO, FILE, text, { message: "clock watch: the automation" }));
    check("une connexion qui ne peut pas ecrire d'automatisme : dit, avec le geste qui lui en donne le droit", r.error instanceof ProviderError && /gh auth refresh -h github\.com -s workflow/.test(r.error.message) && seen().repos[REPO].files.main[FILE] === undefined, r.error?.message);
    r = await attempt(() => gh.putFile(REPO, ".github/scripts/clock-watch.mjs", "x", { message: "clock watch: the script" }));
    check("... ce qui ne touche que les automatismes : un script s'ecrit quand meme", !r.error && seen().repos[REPO].files.main[".github/scripts/clock-watch.mjs"]?.content === "x", r.error?.message);
  }

  // ── Its automation, as the forge knows it ──────────────────────────────────
  console.log("\n── Son automatisme, comme la forge le connait ──");
  {
    const text = markShipped(gh.watchText(WATCHED));
    const name = W.file;
    world({ files: { [FILE]: text }, workflows: { [name]: { state: "active", createdAt: "2026-09-01T08:00:00Z", updatedAt: "2026-09-20T08:00:00Z" } } });
    let r = await attempt(() => gh.watchAutomation(REPO));
    check("son etat, le jour ou la forge l'a vu pour la premiere fois, et celui ou elle l'a vu changer, et son texte", r.result?.state === "active" && r.result.createdAt === "2026-09-01T08:00:00Z" && r.result.updatedAt === "2026-09-20T08:00:00Z" && r.result.text === text && r.result.path === FILE, JSON.stringify(r.result ?? r.error?.message));
    world({ files: { [FILE]: text }, workflows: { [name]: { state: "disabled_inactivity" } } });
    check("... endormi par la forge : dit dans les mots du contrat", (await gh.watchAutomation(REPO))?.state === "asleep");
    world({ files: { [FILE]: text } });
    r = await attempt(() => gh.watchAutomation(REPO));
    check("un fichier que la forge ne connait pas encore comme automatisme : inconnu, sans mot de la forge", r.result?.state === "unknown" && r.result?.detail === null, JSON.stringify(r.result ?? r.error?.message));
    world({});
    r = await attempt(() => gh.watchAutomation(REPO));
    check("pas de veilleur dans le depot : rien (null), apres une lecture reussie", r.result === null && !r.error, r.error?.message);
    world({ files: { [FILE]: text }, workflows: { [name]: { state: "active" } }, fail: { [`GET repos/${REPO}/actions`]: 500 } });
    r = await attempt(() => gh.watchAutomation(REPO));
    check("une lecture ratee est une erreur, jamais un automatisme inconnu (regle 4)", r.error instanceof ProviderError, JSON.stringify(r.result ?? r.error?.message));
    // Its runs: the ones its own schedule started, or every one of them when asked.
    const run = (id, event, at, conclusion) => ({ id, workflow: name, event, status: "completed", conclusion, head_sha: "c0", head_branch: "main", run_attempt: 1, created_at: `${at.slice(0, 14)}00:00Z`, run_started_at: at });
    world({ files: { [FILE]: text }, workflows: { [name]: { state: "active" } }, runs: [run(1, "schedule", "2026-10-01T06:17:30Z", "success"), run(2, "workflow_dispatch", "2026-10-01T09:00:00Z", "failure")] });
    const own = await gh.watchRuns(REPO, { limit: 5 });
    const any = await gh.watchRuns(REPO, { limit: 5, anyStart: true });
    check("ses passages planifies, a leur heure reelle, ou tous quand on les demande : un passage lance a la main n'est jamais compte comme planifie", own.length === 1 && own[0].ok === true && own[0].at === "2026-10-01T06:17:30Z" && any.length === 2 && any[0].ok === false, JSON.stringify({ own, any }));
    world({ files: { [FILE]: text }, workflows: { [name]: { state: "active" } }, fail: { [`GET repos/${REPO}/actions`]: 500 } });
    r = await attempt(() => gh.watchRuns(REPO));
    check("des passages illisibles sont une erreur, jamais « aucun passage »", r.error instanceof ProviderError, JSON.stringify(r.result ?? r.error?.message));

    world({ files: { [FILE]: text }, workflows: { [name]: { state: "active" } } });
    r = await attempt(() => gh.runWatch(REPO));
    const started = seen().repos[REPO].runs.at(-1);
    const end = await attempt(() => gh.waitRun(REPO, r.result?.id, { timeoutSeconds: 5 }));
    check("un veilleur lance a la main : CE passage, par l'identifiant que la forge rend (C8), suivi jusqu'au bout", r.result?.id === String(started?.id) && started?.workflow === name && end.result?.state === "success", JSON.stringify(r.result ?? r.error?.message));
  }

  // ── Who the forge warns ────────────────────────────────────────────────────
  console.log("\n── Qui la forge previent ──");
  {
    const text = markShipped(gh.watchText(WATCHED));
    const name = W.file;
    world({ files: { [FILE]: text }, workflows: { [name]: { state: "active" } } });
    let r = await attempt(() => gh.notifyMe(REPO));
    const puts = seen().calls.filter((c) => c.args.includes("PUT")).map((c) => c.args.find((a) => /actions\/workflows/.test(a)));
    check("la forge previent desormais cette identite : son automatisme endormi puis reveille par elle, et relu eveille", r.result?.awake === true && r.result?.state === "active" && puts.length === 2 && /disable$/.test(puts[0]) && /enable$/.test(puts[1]), JSON.stringify({ r: r.result ?? r.error?.message, puts }));
    world({ files: { [FILE]: text }, workflows: { [name]: { state: "active" } }, lost: [`PUT repos/${REPO}/actions/workflows/${name}/enable`] });
    r = await attempt(() => gh.notifyMe(REPO));
    check("un reveil accepte et jamais applique : ce que la forge montre, relu (le veilleur dort), jamais la demande renvoyee", r.result?.awake === false && r.result?.state === "paused", JSON.stringify(r.result ?? r.error?.message));
    world({});
    r = await attempt(() => gh.notifyMe(REPO));
    check("pas de veilleur : une erreur, rien n'est change", r.error instanceof ProviderError, JSON.stringify(r.result));
  }

  // ── The template ───────────────────────────────────────────────────────────
  {
    const template = readFileSync(join(SCRIPTS, "forge", "providers", "github", "workflows", "watch.yml"), "utf8");
    check("le gabarit ne nomme aucun fournisseur d'horloge", !/cloudflare|scaleway|wrangler/i.test(template));
  }
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) process.exit(1);
