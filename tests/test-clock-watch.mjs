#!/usr/bin/env node
// test-clock-watch.mjs - The watch of a clock (scripts/clock/watch.mjs): an automation on the
// forge that reads the clock from elsewhere with a key that can only read. Against the forge's
// MODULE as a harness opens it: GitHub's, through the stand-in of its command line
// (fixtures/fake-github.mjs: no network, no repository, no account), and a forge kept in memory
// (fixtures/forge-memory.mjs), whose files, step and way of telling are its own. Clocks are kept
// in memory too: no vault. The same suite in the three harnesses; where a harness ships a clock
// module that has a watch, the whole chain is also played with it (its real script, written by
// watch-setup into the forge's copy of the repository, then run as a process of its own against
// the provider's copy served on the loopback).
//
// What it holds: nothing is created, and no key made, before the person's word (a blank run
// changes nothing and meets the refusals of the real one); the key is filed BEFORE the automation
// (an automation is never left without what it reads with), and what a call made is taken back
// when it cannot be filed; a key is never in an answer, nor in an argument of the forge's tool;
// WHICH clock a repository watches is read in its automation, and another clock's watch is never
// replaced; an automation edited by hand is kept; "set" means read back at the forge (rule 7); a
// forge that could not be read is "unknown", never "no watch" (rule 4), and never the code of a
// closed vault; the watch follows the forge's module, never one forge written in the watch.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFakeState } from "./fixtures/fake-state.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const WORK = mkdtempSync(join(tmpdir(), "hv-veilleur-"));
const STATE = join(WORK, "github.json");
process.env.HYPERVIBE_GH_BIN = join(HERE, "fixtures", "fake-github.mjs");
process.env.FAKE_GITHUB_STATE = STATE;
process.env.HYPERVIBE_FORGE_APPEAR_MS = "0";
process.env.HYPERVIBE_FORGE_POLL_MS = "0";
for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "HV_GITHUB_TOKEN", "HV_GITHUB_ACCOUNT"]) delete process.env[name];
const load = (...parts) => import(pathToFileURL(join(ROOT, ...parts)).href);
const forgeFacade = await load("scripts", "forge", "forge.mjs");
const gh = await load("scripts", "forge", "providers", "github", "index.mjs");
const { markShipped, untouchedShipped } = await load("scripts", "forge", "contract.mjs");
const { memoryForge } = await load("tests", "fixtures", "forge-memory.mjs");
const watch = await load("scripts", "clock", "watch.mjs");
const facade = await load("scripts", "clock", "clock.mjs");
const contract = await load("scripts", "clock", "contract.mjs");
const { EXIT, ProviderError, unsupported } = await load("scripts", "stack", "contract.mjs");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).slice(0, 500)})` : ""}`);
}
// Everything a verb answered, to check at the end that no key ever came back.
const SAID = [];
const said = (r) => (SAID.push(JSON.stringify(r ?? null)), r);
async function attempt(fn) {
  try {
    return { result: said(await fn()) };
  } catch (e) {
    said({ error: e?.message, ...e });
    return { error: e };
  }
}
const show = (r) => JSON.stringify(r.result ?? `${r.error?.message} [${r.error?.code}] ${r.error?.reason ?? ""}`);
const { token: TOKEN, space: SPACE, id: ID } = contract.WATCH_ENV;
const W = gh.meta.watch;
const LAYOUT = gh.meta.ciLayout;
const WATCH_FILE = gh.watchPath();
const WATCH_NAME = WATCH_FILE.split("/").pop();
const SCRIPT = `${LAYOUT.scripts}/${contract.WATCH_SCRIPT}`;
const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();

// ── GitHub, through the stand-in of its command line ────────────────────────
// The module is GitHub's own: what the watch writes there (the automation's text, where the
// scripts go, the secret's name), how a run is started and followed, how GitHub is made to tell a
// person. Only the command line is replaced. Every call's arguments are kept here as well, to
// check at the end that no key was ever handed to the tool in one.
const ARGS = [];
let shas = 0;
const freshSha = () => `e${String(++shas).padStart(39, "0")}`;
/** A repository as the stand-in keeps one (fake-github.mjs, newRepo), for a recette's start. */
function seeded({ private: priv = true, description = null, files = {}, workflows = {}, runs = [] } = {}) {
  return { private: priv, default_branch: "main", archived: false, description, branches: { main: [freshSha()] }, tags: {}, files: { main: Object.fromEntries(Object.entries(files).map(([p, c]) => [p, { content: c, sha: freshSha() }])) }, variables: {}, secrets: {}, collaborators: {}, invitations: [], pulls: [], workflows, runs, protection: {} };
}
/** One call of the journal: the route it took ("METHOD path" for the API, the command otherwise). */
function routeOf(c) {
  if (c.args[0] !== "api") return { method: c.args[0], path: c.args.slice(1).join(" ") };
  const x = c.args.indexOf("-X");
  return { method: x >= 0 ? c.args[x + 1] : "GET", path: c.args.find((a, k) => k > 0 && !a.startsWith("-") && c.args[k - 1] !== "-X") ?? "" };
}
/** The forge for one part of the recette: the stand-in's state written whole, then GitHub's module
 *  opened by the forge's facade as a person's harness opens it (the session of the machine).
 *  `home`: the organisation's account, as an administrator's harness knows it. */
async function github({ me = "alice", home = null, scopes = "repo, workflow", repos = {}, ...rest } = {}) {
  if (existsSync(STATE)) ARGS.push(...readFakeState(STATE).calls.map((c) => JSON.stringify(c.args)));
  const accounts = { alice: { type: "User" }, bob: { type: "User" }, atelier: { type: "Organization" } };
  writeFileSync(STATE, JSON.stringify({ me, accounts, repos, ...(scopes === null ? {} : { scopes }), ...rest }));
  const w = {
    forge: null,
    async open({ home: h = home, identity = "session", credential = () => null } = {}) {
      w.forge = await forgeFacade.openForge({ projectDir: WORK, module: gh, credential, identity, options: h ? { account: h } : {} });
      return w;
    },
    get s() {
      return readFakeState(STATE);
    },
    set(fn) {
      const s = w.s;
      fn(s);
      writeFileSync(STATE, JSON.stringify(s));
    },
    /** A repository as the stand-in shows it now: files of its default branch, secrets with the
     *  value each was given (the recette's eyes only), automations' states, runs. */
    repo(name) {
      const r = w.s.repos?.[name];
      if (!r) return null;
      return { private: r.private, description: r.description ?? null, files: new Map(Object.entries(r.files?.[r.default_branch] ?? {}).map(([p, f]) => [p, f.content])), secrets: new Map(Object.keys(r.secrets ?? {}).map((n) => [n, r.secretValues?.[n] ?? null])), state: r.workflows?.[WATCH_NAME]?.state ?? null };
    },
    mark: () => (w.s.calls ?? []).length,
    calls: (since = 0) => (w.s.calls ?? []).slice(since).map((c, i) => ({ ...c, ...routeOf(c), i: since + i })),
    created: (since) => w.calls(since).flatMap((c) => {
      const m = c.method === "POST" ? /^(?:user|orgs\/([^/]+))\/repos$/.exec(c.path) : null;
      return m ? [`${m[1] ?? c.by}/${JSON.parse(c.stdin || "{}").name}`] : [];
    }),
    writes: (since) => w.calls(since).flatMap((c) => {
      const m = c.method === "PUT" ? /^repos\/[^/]+\/[^/]+\/contents\/(.+)$/.exec(c.path) : null;
      return m ? [{ path: decodeURIComponent(m[1]), by: c.by, i: c.i }] : [];
    }),
    secretsSet: (since) => w.calls(since).filter((c) => c.args[0] === "secret" && c.args[1] === "set").map((c) => ({ name: c.args[2], i: c.i })),
    dispatches: (since) => w.calls(since).flatMap((c) => {
      const m = c.method === "POST" ? /\/actions\/workflows\/([^/]+)\/dispatches$/.exec(c.path) : null;
      return m ? [{ file: m[1], by: c.by }] : [];
    }),
    toggles: (since) => w.calls(since).flatMap((c) => {
      const m = c.method === "PUT" ? /\/actions\/workflows\/[^/]+\/(enable|disable)$/.exec(c.path) : null;
      return m ? [{ enabled: m[1] === "enable", by: c.by }] : [];
    }),
    /** The watch's runs, newest first as the recette writes them (the stand-in keeps them oldest
     *  first). */
    runs(repo, list) {
      w.set((s) => {
        s.repos[repo].runs = [...list].reverse().map((x, k) => ({ id: 900 + k, workflow: WATCH_NAME, event: x.scheduled ? "schedule" : "workflow_dispatch", status: "completed", conclusion: x.ok ? "success" : "failure", head_sha: s.repos[repo].branches.main.at(-1), head_branch: "main", run_attempt: 1, created_at: x.at, run_started_at: x.at }));
      });
    },
    file(repo, path, content) {
      w.set((s) => {
        s.repos[repo].files.main[path] = { content, sha: freshSha() };
      });
    },
  };
  return w.open();
}

// ── clocks kept in memory ───────────────────────────────────────────────────
const IDENTIFIERS = [{ name: SPACE, value: "espace-1", secret: false }, { name: ID, value: "horloge-1", secret: false }];
const KEY_SHEET = "scripts/clock/providers/faux/SETUP.md";
/** A clock whose module MAKES its watch's key (shown once), or one whose key the PERSON makes
 *  (`handMade`: kept where the module reads it, checked before it is handed over). */
function fakeClock({ handMade = false, provider = "faux", identifiers = IDENTIFIERS } = {}) {
  const k = { keys: [], calls: [], kept: null, clock: true, rights: true, tookBack: 0, removed: [], expiresAt: null, made: 0 };
  const window = { item: "FAUX", field: "read_key", page: "https://faux.example/cles" };
  const mod = {
    meta: { provider, displayName: "Faux", unsupported: {}, ...(handMade ? { readSecret: { ...window, label: "la cle de lecture du faux" } } : {}) },
    watch: () => ({
      files: [{ path: contract.WATCH_SCRIPT, content: "// ce que le veilleur du faux fait tourner\n" }, { path: "clock-pulse.mjs", content: "// sa lecture des passages\n" }],
      env: Object.values(contract.WATCH_ENV),
      alertsOn: ["le faux se tait", "le faux ne peut pas etre lu"],
    }),
    async watchAccess({ rotate = false, inspect = false } = {}) {
      k.calls.push({ rotate, inspect });
      if (!k.clock) throw new ProviderError(EXIT.NOT_CONFIGURED, "No clock is set up on this account yet: there is nothing to watch.", { reason: "absent", procedure: `${KEY_SHEET}#setup` });
      const base = { scope: "espace-1", expiresAt: k.expiresAt, previousKeys: k.keys.length, identifiers, takeBack: async () => {} };
      if (handMade) {
        if (inspect) return { ...base, existing: Boolean(k.kept), variables: [] };
        if (rotate) throw new ProviderError(EXIT.NOT_CONFIGURED, "The read-only key is made by the person.", { reason: "made-by-hand", procedure: `${KEY_SHEET}#read-key`, window });
        if (!k.kept) throw new ProviderError(EXIT.NOT_CONFIGURED, "The clock has no read-only key yet.", { reason: "no-read-key", procedure: `${KEY_SHEET}#read-key`, window });
        if (k.kept === "PAS-BORNEE") throw new ProviderError(EXIT.ERROR, "The key filed as the clock's read-only key is not one.", { reason: "not-bounded", procedure: `${KEY_SHEET}#read-key` });
        return { ...base, existing: true, variables: [{ name: TOKEN, value: k.kept, secret: true }, ...identifiers] };
      }
      if (inspect || (k.keys.length > 0 && !rotate)) return { ...base, existing: k.keys.length > 0, variables: [] };
      if (!k.rights) throw Object.assign(unsupported(provider, "watchAccess", `${KEY_SHEET}#watch-key`), { reason: "rights" });
      k.made += 1;
      const value = `cle-de-lecture-faite-${k.made}-${provider}`;
      k.keys.push(value);
      return {
        ...base,
        existing: false,
        previousKeys: k.keys.length - 1,
        variables: [{ name: TOKEN, value, secret: true }, ...identifiers],
        takeBack: async () => {
          k.keys.splice(k.keys.indexOf(value), 1);
          k.tookBack += 1;
        },
      };
    },
    async removeWatchAccess({ oldKeysOnly = false } = {}) {
      const doomed = oldKeysOnly ? k.keys.slice(0, -1) : [...k.keys];
      k.keys = k.keys.filter((x) => !doomed.includes(x));
      k.removed.push(...doomed);
      return { removed: doomed.map((_, i) => `cle-${i + 1}`), kept: k.keys.map((_, i) => `cle-${i + 1}`) };
    },
  };
  return { mod, k };
}
const stOf = (mod, options = {}) => ({ provider: mod.meta.provider, displayName: mod.meta.displayName, module: mod, options, projectDir: WORK });
const fast = { patienceMs: 0 };
const REPO = `alice/${W.repository}`;
/** The watch of an ORGANISATION's clock: in the organisation's account, shared by its administrators. */
const ORG = `atelier/${W.repository}`;
const KEYS = [];
/** Every key a fake clock made or was given, to check that none ever came back in an answer. */
const track = (k) => {
  for (const v of [...k.keys, ...k.removed, k.kept]) if (v && !KEYS.includes(v)) KEYS.push(v);
};

try {
  // ── A clock that ships no watch ────────────────────────────────────────────
  console.log("── Une horloge qui ne livre pas de veilleur ──");
  {
    const w = await github();
    const bare = { meta: { provider: "sans-veilleur", displayName: "Sans", unsupported: { watch: "scripts/clock/providers/sans-veilleur/SETUP.md#watch", watchAccess: "scripts/clock/providers/sans-veilleur/SETUP.md#watch" } } };
    let r = await attempt(() => watch.watchStatus(stOf(bare), { forge: w.forge }));
    check("son etat le dit, avec la section de SA fiche, sans rien demander a la forge", r.result?.watch === "unsupported" && /SETUP\.md#watch$/.test(r.result?.procedure ?? "") && w.calls().length === 0, show(r));
    r = await attempt(() => watch.watchSetup(stOf(bare), { forge: w.forge, ...fast }));
    const run = await attempt(() => watch.watchRun(stOf(bare), { forge: w.forge }));
    const notify = await attempt(() => watch.watchNotify(stOf(bare), { forge: w.forge }));
    check("le mettre en place, le lancer, s'en faire prevenir : 6, avec cette section, rien n'est demande a la forge", [r, run, notify].every((x) => x.error?.code === EXIT.UNSUPPORTED && /SETUP\.md#watch$/.test(x.error?.procedure ?? "")) && w.calls().length === 0, show(r));
  }

  // ── Where the watch stands, read without changing anything ─────────────────
  console.log("\n── L'etat d'un veilleur, lu sans rien changer ──");
  {
    const w = await github();
    const { mod, k } = fakeClock();
    const st = stOf(mod);
    let r = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("aucun depot de veilleur : absent, avec le depot ou il serait, la section qui dit comment, et ce qui le ferait alerter", r.result?.watch === "absent" && r.result?.repository === REPO && /WATCH\.md#setup$/.test(r.result?.procedure ?? "") && r.result?.alertsOn.length === 2, show(r));
    check("... et rien n'a ete demande au module de l'horloge, ni cree ou ecrit a la forge", k.calls.length === 0 && w.created().length === 0 && w.writes().length === 0 && w.secretsSet().length === 0);
    await w.open({ home: "atelier" });
    r = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("un harnais qui connait le compte de son organisation a la forge y cherche le veilleur, pas dans le compte de la personne", r.result?.repository === ORG, show(r));
    r = await attempt(() => watch.watchStatus(stOf(mod, { watchRepository: "atelier/veille-de-l-horloge" }), { forge: w.forge }));
    check("... ou dans le depot que nomme le manifeste", r.result?.repository === "atelier/veille-de-l-horloge", show(r));
    r = await attempt(() => watch.watchStatus(st, { forge: w.forge, repo: "bob/une-autre-veille" }));
    check("... ou dans celui qu'on lui nomme, qui l'emporte", r.result?.repository === "bob/une-autre-veille", show(r));
    const bad = [];
    for (const name of ["une-veille", "bob/", "bob/a b", "bob/x; rm -rf /", "../bob/x", "bob/x/y"]) {
      const e = (await attempt(() => watch.watchStatus(st, { forge: w.forge, repo: name }))).error;
      if (e?.code !== EXIT.ERROR) bad.push(name);
    }
    check("un nom qui n'est pas celui d'un depot est refuse", bad.length === 0, bad.join(" | "));
    await w.open({ home: null });
    w.set((s) => {
      s.me = null;
    });
    r = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("une forge ou personne n'est connecte : inconnu, avec la marche a suivre, jamais « pas de veilleur » ni un compte devine", r.result?.watch === "unknown" && r.result?.reason === "forge-not-ready" && /WATCH\.md#forge$/.test(r.result?.procedure ?? ""), show(r));
    w.set((s) => {
      s.me = "alice";
      s.readable = false;
    });
    r = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("une forge illisible : inconnu, jamais absent (regle 4)", r.result?.watch === "unknown" && r.result?.reason === "unreachable" && typeof r.result?.detail === "string", show(r));
    w.set((s) => {
      s.readable = true;
      s.fail = { [`GET repos/${REPO}`]: 500 };
    });
    r = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("... de meme quand seul son depot ne se lit pas : inconnu, avec le depot", r.result?.watch === "unknown" && r.result?.reason === "unreachable" && r.result?.repository === REPO, show(r));
    w.set((s) => {
      delete s.fail;
      s.repos[REPO] = seeded({ files: { [WATCH_FILE]: "name: Autre chose\non:\n  push:\n" } });
    });
    r = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("un fichier de ce nom que le harnais n'a pas ecrit : dit tel, jamais pris pour un veilleur", r.result?.watch === "unknown" && r.result?.reason === "not-a-watch" && /WATCH\.md#other-clock$/.test(r.result?.procedure ?? ""), show(r));
  }

  // ── Setting the watch up, at blank ─────────────────────────────────────────
  console.log("\n── La mise en place a blanc : dit, ne change rien, rencontre les refus de la vraie ──");
  {
    const w = await github();
    const { mod, k } = fakeClock();
    let r = await attempt(() => watch.watchSetup(stOf(mod), { forge: w.forge, dryRun: true, ...fast }));
    const out = r.result?.out;
    check("elle dit ce qu'elle ferait : le depot prive, la cle, quatre fichiers, un passage", r.result?.code === 0 && out?.dryRun === true && out?.repositoryExists === false && out?.key === "to-make" && out?.would.length === 2 + 4 + 1 && out.would[0] === `create the private repository ${REPO}` && /make a key that can only read/.test(out.would[1]), show(r));
    check("... ce qu'elle veillerait, quand, et qui serait prevenu", out?.watches?.provider === "faux" && out?.watches?.space === "espace-1" && out?.watches?.id === "horloge-1" && out?.schedule === W.schedule && out?.everySeconds === 10800 && out?.notifies === "alice" && out?.notifiesYou === true, show(r));
    check("... et ne cree rien : ni depot, ni cle (le module n'a ete que lu), ni fichier, ni secret, ni passage", w.created().length === 0 && k.keys.length === 0 && k.calls.every((c) => c.inspect) && w.writes().length === 0 && w.secretsSet().length === 0 && w.dispatches().length === 0);
    w.set((s) => {
      s.scopes = "repo";
    });
    r = await attempt(() => watch.watchSetup(stOf(mod), { forge: w.forge, dryRun: true, ...fast }));
    check("une connexion qui ne peut pas ecrire d'automatisme : dit des l'essai a blanc, avec le geste qui lui en donne le droit", r.result?.out?.mayWriteAutomations === false && r.result?.out?.writeRight === W.writeRight && /WATCH\.md#forge$/.test(r.result?.out?.procedure ?? ""), show(r));
    r = await attempt(() => watch.watchSetup(stOf(mod), { forge: w.forge, ...fast }));
    check("... et pour de vrai : 7 avant tout changement, ni depot ni cle", r.error?.code === EXIT.NOT_CONFIGURED && r.error?.reason === "forge-not-ready" && r.error?.writeRight === W.writeRight && w.created().length === 0 && k.keys.length === 0, show(r));
    w.set((s) => {
      delete s.scopes;
    });
    r = await attempt(() => watch.watchSetup(stOf(mod), { forge: w.forge, dryRun: true, ...fast }));
    check("une connexion dont on ne sait pas si elle le peut : rien n'est affirme, l'essai continue", r.result?.code === 0 && r.result?.out?.mayWriteAutomations === undefined, show(r));
    w.set((s) => {
      s.scopes = "repo, workflow";
    });

    // A key the person makes: a blank run may read and check it, and meets its refusal.
    const hand = fakeClock({ handMade: true });
    r = await attempt(() => watch.watchSetup(stOf(hand.mod), { forge: w.forge, dryRun: true, ...fast }));
    check("une cle que la personne doit faire et qui manque : l'essai a blanc le dit deja (7), avec la fiche et de quoi ouvrir la fenetre", r.result?.code === EXIT.NOT_CONFIGURED && r.result?.out?.key === "needed" && r.result?.out?.dryRun === true && /SETUP\.md#read-key$/.test(r.result?.out?.procedure ?? "") && r.result?.out?.window?.field === "read_key" && w.created().length === 0, show(r));
    hand.k.kept = "cle-de-lecture-faite-a-la-main";
    track(hand.k);
    r = await attempt(() => watch.watchSetup(stOf(hand.mod), { forge: w.forge, dryRun: true, ...fast }));
    check("... rangee et verifiee : l'essai dit qu'elle serait posee dans le depot, sans la poser", r.result?.code === 0 && r.result?.out?.key === "to-file" && r.result?.out?.would.some((x) => /file the clock's read-only key/.test(x)) && w.secretsSet().length === 0, show(r));
    const none = fakeClock();
    none.k.clock = false;
    r = await attempt(() => watch.watchSetup(stOf(none.mod), { forge: w.forge, dryRun: true, ...fast }));
    check("sans horloge, rien a veiller : 7, a blanc comme pour de vrai", r.error?.code === EXIT.NOT_CONFIGURED && r.error?.reason === "absent" && w.created().length === 0, show(r));
    r = await attempt(() => watch.watchSetup(stOf(mod), { forge: w.forge, dryRun: true, schedule: "* * * * *", ...fast }));
    const never = await attempt(() => watch.watchSetup(stOf(mod), { forge: w.forge, dryRun: true, schedule: "0 0 31 2 *", ...fast }));
    const unreadableSchedule = await attempt(() => watch.watchSetup(stOf(mod), { forge: w.forge, dryRun: true, schedule: "0 8 * * MON", ...fast }));
    check("un horaire plus serre que le pas de la forge, un horaire qui ne passe jamais, un horaire illisible : refuses", [r, never, unreadableSchedule].every((x) => x.error?.code === EXIT.ERROR), `${show(r)} ${show(never)} ${show(unreadableSchedule)}`);
    // Two runs a minute apart, the next one an hour later: the longest gap says nothing of the
    // shortest, and the forge runs nothing more often than its own step.
    const tight = await attempt(() => watch.watchSetup(stOf(mod), { forge: w.forge, dryRun: true, schedule: "0,1 * * * *", ...fast }));
    check("... et un horaire dont deux passages se suivent de trop pres, meme quand les autres sont espaces", tight.error?.code === EXIT.ERROR && /minutes at the shortest/.test(tight.error?.message ?? "") && w.created().length === 0, show(tight));
  }

  // ── Setting the watch up ───────────────────────────────────────────────────
  console.log("\n── La mise en place : le depot, la cle, les scripts, l'automatisme, relus ; puis un passage ──");
  {
    const w = await github({ home: "atelier" });
    const { mod, k } = fakeClock();
    const st = stOf(mod);
    let r = await attempt(() => watch.watchSetup(st, { forge: w.forge, ...fast }));
    track(k);
    const out = r.result?.out;
    let repo = w.repo(ORG);
    check("le depot du veilleur est cree, prive, avec ce qu'il est dans sa description", w.created().join() === ORG && repo?.private === true && repo.description === W.description, show(r));
    check("la cle est faite par le module de l'horloge, et posee dans les secrets du depot sous le nom que lit l'automatisme", k.keys.length === 1 && repo.secrets.get(W.secret) === k.keys[0] && repo.secrets.size === 1 && out?.key === "made");
    const writes = w.writes();
    check("... AVANT tout fichier : un automatisme n'est jamais la sans ce qu'il lit", w.secretsSet().length === 1 && w.secretsSet()[0].i < writes[0]?.i && writes.length === 4);
    const order = writes.map((x) => x.path);
    check("les scripts d'abord, l'automatisme en dernier : il ne tourne qu'une fois tout ce qu'il appelle en place", order.at(-1) === WATCH_FILE && order.slice(0, 3).every((p) => p.startsWith(`${LAYOUT.scripts}/`)) && order.includes(SCRIPT) && order.includes(`${LAYOUT.scripts}/ci-context.mjs`), order.join(" "));
    check("ce que le depot porte : le script du module tel qu'il le livre, et ce par quoi il parle au passage, tel que la forge le livre", repo.files.get(SCRIPT) === mod.watch().files[0].content && repo.files.get(`${LAYOUT.scripts}/clock-pulse.mjs`) === mod.watch().files[1].content && repo.files.get(`${LAYOUT.scripts}/ci-context.mjs`) === gh.ciFiles()[0].content);
    const automation = gh.readWatch(repo.files.get(WATCH_FILE));
    check("l'automatisme porte la marque du harnais, et dit QUELLE horloge il veille, quand, et qui la forge previent", untouchedShipped(repo.files.get(WATCH_FILE)) && automation?.provider === "faux" && automation.space === "espace-1" && automation.id === "horloge-1" && automation.schedule === W.schedule && automation.everySeconds === 10800 && automation.notifies === "alice", JSON.stringify(automation));
    check("la mise en place est relue a la forge avant d'etre dite faite (regle 7)", r.result?.code === 0 && out?.ok === true && out?.confirmed === true && out.files.every((x) => x.was === "absent" && x.now === "current") && out.changed.length === 1 + 1 + 4, show(r));
    check("... puis le veilleur passe une fois, CE passage suivi jusqu'au bout, et la reponse dit ce qu'il a vu", w.dispatches().length === 1 && w.dispatches()[0].file === WATCH_NAME && out?.firstRun?.ok === true && out.firstRun.conclusion === "success", show(r));
    check("... avec qui est prevenu, la condition pour qu'il le soit, et les pages ou le verifier", out?.notifies === "alice" && out?.notifiesYou === true && out?.notifications === W.notifies && out?.notificationsPage === W.notificationsPage && /WATCH\.md#notifications$/.test(out?.procedure ?? "") && out?.automationsPage === gh.watchPage(ORG));

    // A second time: nothing to do.
    const before = { writes: w.writes().length, secrets: w.secretsSet().length, keys: k.keys.length };
    r = await attempt(() => watch.watchSetup(st, { forge: w.forge, run: false, ...fast }));
    check("une seconde mise en place ne change rien : la cle est gardee, aucun fichier n'est reecrit", r.result?.out?.confirmed === true && r.result.out.key === "kept" && r.result.out.changed.length === 0 && w.writes().length === before.writes && w.secretsSet().length === before.secrets && k.keys.length === before.keys && r.result.out.files.every((x) => x.was === "current"), show(r));
    check("... et --no-run ne lance pas le veilleur", w.dispatches().length === 1 && r.result.out.firstRun === undefined);
    check("... un depot qui tient deja sa cle : le module n'est meme pas sollicite pour en faire une, il n'est que lu", k.calls.slice(-1)[0].inspect === true && k.calls.filter((c) => !c.inspect).length === 1);

    // The schedule, and who is told.
    r = await attempt(() => watch.watchSetup(st, { forge: w.forge, schedule: "42 */6 * * *", run: false, ...fast }));
    check("un autre horaire : seul l'automatisme est reecrit, et il le dit", r.result?.out?.confirmed === true && r.result.out.changed.join() === WATCH_FILE && gh.readWatch(w.repo(ORG).files.get(WATCH_FILE)).schedule === "42 */6 * * *" && r.result.out.everySeconds === 21600, show(r));
    w.set((s) => {
      s.me = "bob";
    });
    r = await attempt(() => watch.watchSetup(st, { forge: w.forge, run: false, ...fast }));
    check("une autre personne qui ne change pas l'horaire : la forge previent toujours la premiere, et la reponse le dit", r.result?.out?.notifies === "alice" && r.result.out.notifiesYou === false && r.result.out.changed.length === 0 && gh.readWatch(w.repo(ORG).files.get(WATCH_FILE)).notifies === "alice", show(r));
    r = await attempt(() => watch.watchSetup(st, { forge: w.forge, schedule: "17 */3 * * *", run: false, ...fast }));
    check("... qui change l'horaire : c'est elle que la forge previent desormais, et l'automatisme le dit", r.result?.out?.notifies === "bob" && r.result.out.notifiesYou === true && gh.readWatch(w.repo(ORG).files.get(WATCH_FILE)).notifies === "bob" && w.writes().at(-1).by === "bob", show(r));
    w.set((s) => {
      s.me = "alice";
    });

    // A new key: next to the one in service, filed, then the old one goes.
    const filed = w.secretsSet().length;
    r = await attempt(() => watch.watchSetup(st, { forge: w.forge, rotateKey: true, run: false, ...fast }));
    track(k);
    check("une nouvelle cle : faite a cote de celle en service, posee dans le depot, puis l'ancienne retiree", r.result?.out?.key === "rotated" && k.keys.length === 1 && k.removed.length === 1 && w.repo(ORG).secrets.get(W.secret) === k.keys[0] && w.secretsSet().length === filed + 1 && r.result.out.keysRemoved.length === 1, show(r));
    // The repository lost its secret while the provider still holds a key that cannot be read again.
    const clearSecrets = () =>
      w.set((s) => {
        s.repos[ORG].secrets = {};
        s.repos[ORG].secretValues = {};
      });
    clearSecrets();
    r = await attempt(() => watch.watchSetup(st, { forge: w.forge, run: false, ...fast }));
    track(k);
    check("un depot qui ne tient plus sa cle, alors que celle du fournisseur ne se relit pas : une nouvelle est faite et posee, l'ancienne retiree", r.result?.out?.key === "rotated" && w.repo(ORG).secrets.get(W.secret) === k.keys[0] && k.keys.length === 1 && k.removed.length === 2, show(r));
    // The key cannot be filed: what the call made is taken back.
    clearSecrets();
    w.set((s) => {
      s.fail = { "secret set": 500 };
    });
    const tookBack = k.tookBack;
    r = await attempt(() => watch.watchSetup(st, { forge: w.forge, run: false, ...fast }));
    track(k);
    check("une cle que la forge refuse de poser est defaite chez le fournisseur : jamais une cle faite et rangee nulle part", r.error?.code === EXIT.ERROR && k.tookBack === tookBack + 1 && w.repo(ORG).secrets.size === 0, show(r));
    check("... et l'erreur de la forge sort comme une erreur, jamais sous le code d'un coffre ferme", r.error instanceof ProviderError && r.error.code !== EXIT.LOCKED && /WATCH\.md#forge$/.test(r.error?.procedure ?? "") && /run this again/.test(r.error?.message ?? ""));
    w.set((s) => {
      delete s.fail;
    });
    await watch.watchSetup(st, { forge: w.forge, run: false, ...fast });
    track(k);

    // What the harness ships changed since: the scripts are brought up to date.
    w.file(ORG, SCRIPT, "// le script d'une version d'avant\n");
    let s = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("un script d'une version d'avant : l'etat le dit", s.result?.files?.find((x) => x.path === SCRIPT)?.state === "older" && s.result.problems.some((p) => /not what this harness ships/.test(p)), show(s));
    r = await attempt(() => watch.watchSetup(st, { forge: w.forge, run: false, ...fast }));
    check("... et la mise en place le remet a niveau, lui seul", r.result?.out?.changed.join() === SCRIPT && w.repo(ORG).files.get(SCRIPT) === mod.watch().files[0].content, show(r));
    // An automation edited by hand is the person's.
    const edited = w.repo(ORG).files.get(WATCH_FILE).replace("timeout-minutes: 10", "timeout-minutes: 5");
    w.file(ORG, WATCH_FILE, edited);
    r = await attempt(() => watch.watchSetup(st, { forge: w.forge, run: false, ...fast }));
    check("un automatisme retouche a la main est garde tel quel, et nomme", r.result?.out?.confirmed === true && r.result.out.customised.join() === WATCH_FILE && w.repo(ORG).files.get(WATCH_FILE) === edited && r.result.out.changed.length === 0, show(r));
    r = await attempt(() => watch.watchSetup(st, { forge: w.forge, replaceCustomised: true, run: false, ...fast }));
    check("... et remplace seulement sur la parole de la personne", r.result?.out?.customised.length === 0 && untouchedShipped(w.repo(ORG).files.get(WATCH_FILE)) && r.result.out.changed.join() === WATCH_FILE, show(r));

    // The forge refuses a file on the way.
    w.file(ORG, WATCH_FILE, w.repo(ORG).files.get(WATCH_FILE).replace("17 */3", "18 */3"));
    w.set((s2) => {
      s2.fail = { [`PUT repos/${ORG}/contents/${WATCH_FILE}`]: 500 };
    });
    r = await attempt(() => watch.watchSetup(st, { forge: w.forge, replaceCustomised: true, run: false, ...fast }));
    check("un fichier que la forge refuse en chemin : une erreur qui dit de relancer, ce qui etait fait reste", r.error?.code === EXIT.ERROR && /run this again/.test(r.error?.message ?? "") && w.repo(ORG).secrets.size === 1, show(r));
    w.set((s2) => {
      delete s2.fail;
    });
    repo = w.repo(ORG);
  }
  {
    // The forge does not know the automation yet: never said in place.
    const w = await github({ noRegister: true });
    const { mod, k } = fakeClock();
    const r = await attempt(() => watch.watchSetup(stOf(mod), { forge: w.forge, ...fast }));
    track(k);
    check("un automatisme que la forge ne fait pas encore tourner n'est jamais dit en place, et n'est pas lance", r.result?.code === 0 && r.result?.out?.confirmed === false && /does not run the automation yet/.test(r.result?.out?.reason ?? "") && w.dispatches().length === 0 && r.result.out.firstRun === undefined, show(r));
    const s = await attempt(() => watch.watchStatus(stOf(mod), { forge: w.forge }));
    check("... et son etat dit qu'on ne sait pas encore s'il tourne, sans lire de passages qu'il n'a pas", s.result?.watch === "set" && s.result.state === "unknown" && s.result.lastRun === null, show(s));
  }
  {
    // The forge accepts and does not show: never said in place (rule 7).
    const w = await github({ lost: ["secret set"] });
    const { mod, k } = fakeClock();
    let r = await attempt(() => watch.watchSetup(stOf(mod), { forge: w.forge, ...fast }));
    track(k);
    check("une cle que la forge accepte et ne montre pas : une erreur qui dit de relancer, la cle defaite chez le fournisseur, aucun fichier, aucun passage", r.error?.code === EXIT.ERROR && /run this again/.test(r.error?.message ?? "") && k.tookBack === 1 && k.keys.length === 0 && w.writes().length === 0 && w.dispatches().length === 0, show(r));
    const g = await github({ lost: [`PUT repos/${REPO}/contents/${LAYOUT.scripts}/clock-pulse.mjs`] });
    const second = fakeClock();
    r = await attempt(() => watch.watchSetup(stOf(second.mod), { forge: g.forge, ...fast }));
    track(second.k);
    check("un script que la forge accepte et ne montre pas : une erreur qui dit de relancer, jamais dit en place, et le veilleur n'est pas lance", r.error?.code === EXIT.ERROR && /run this again/.test(r.error?.message ?? "") && !g.writes().some((x) => x.path === WATCH_FILE) && g.dispatches().length === 0, show(r));
    // A new key the repository does not show: the keys in service stay at the provider.
    const h = await github();
    const third = fakeClock();
    await watch.watchSetup(stOf(third.mod), { forge: h.forge, run: false, ...fast });
    h.set((s) => {
      s.repos[REPO].secrets = {};
      s.repos[REPO].secretValues = {};
      s.lost = ["secret set"];
    });
    r = await attempt(() => watch.watchSetup(stOf(third.mod), { forge: h.forge, run: false, ...fast }));
    track(third.k);
    check("une nouvelle cle que le depot ne montre pas : elle est defaite, et celle d'avant n'est pas retiree chez le fournisseur", r.error?.code === EXIT.ERROR && third.k.keys.length === 1 && third.k.removed.length === 0 && third.k.tookBack === 1, show(r));
  }
  {
    // A first watch that fails says what it saw: the watch works, the clock has a problem.
    const w = await github({ conclusion: "failure", failedLog: "##[error]The clock is silent: its last run started at 2026-10-01T05:12:00Z, and it runs every minute.\n##[error]Process completed with exit code 1.\n" });
    const { mod, k } = fakeClock();
    const r = await attempt(() => watch.watchSetup(stOf(mod), { forge: w.forge, ...fast }));
    track(k);
    check("un premier passage qui echoue : le veilleur est en place, et la reponse dit ce qu'il a vu de l'horloge, dans ses mots", r.result?.code === 0 && r.result?.out?.confirmed === true && r.result.out.firstRun?.ok === false && /The clock is silent/.test(r.result.out.firstRun?.reason ?? ""), show(r));
  }
  {
    // A first run that cannot be started: the watch is in place all the same, and the answer says
    // the run is still to be made.
    const w = await github({ fail: { [`POST repos/${REPO}/actions/workflows/${WATCH_NAME}/dispatches`]: 500 } });
    const { mod, k } = fakeClock();
    const r = await attempt(() => watch.watchSetup(stOf(mod), { forge: w.forge, ...fast }));
    track(k);
    check("un premier passage qui ne peut pas etre lance : le veilleur est en place quand meme, et la reponse dit que le passage reste a faire", r.result?.code === 0 && r.result?.out?.confirmed === true && r.result.out.firstRun?.ok === null && typeof r.result.out.firstRun?.reason === "string", show(r));
    const byHand = await attempt(() => watch.watchRun(stOf(mod), { forge: w.forge }));
    check("... et le lancer a la main dit qu'il n'est pas parti", byHand.error?.code === EXIT.ERROR && /Nothing was started/.test(byHand.error?.message ?? ""), show(byHand));
    const blind = await github({ noRunDetails: true });
    const fourth = fakeClock();
    await watch.watchSetup(stOf(fourth.mod), { forge: blind.forge, run: false, ...fast });
    track(fourth.k);
    const unfollowed = await attempt(() => watch.watchRun(stOf(fourth.mod), { forge: blind.forge }));
    check("une forge qui lance un passage sans dire lequel : jamais suivi a l'aveugle (C8), une erreur", unfollowed.error?.code === EXIT.ERROR && /not followed blind/.test(unfollowed.error?.message ?? ""), show(unfollowed));
  }

  // ── The refusals ───────────────────────────────────────────────────────────
  console.log("\n── Ce qui est refuse, sans rien changer ──");
  {
    const w = await github();
    const { mod, k } = fakeClock();
    const st = stOf(mod);
    w.set((s) => {
      s.repos[REPO] = seeded({ private: false });
    });
    let r = await attempt(() => watch.watchSetup(st, { forge: w.forge, ...fast }));
    check("un depot de ce nom qui n'est pas prive : refuse, ni cle ni fichier", r.error?.code === EXIT.ERROR && r.error?.reason === "not-private" && /WATCH\.md#repository$/.test(r.error?.procedure ?? "") && k.keys.length === 0 && w.writes().length === 0, show(r));
    w.set((s) => {
      s.repos[REPO] = { ...seeded(), visibilityUnsaid: true };
    });
    r = await attempt(() => watch.watchSetup(st, { forge: w.forge, ...fast }));
    check("un depot dont la forge ne dit pas s'il est prive : jamais tenu pour prive (C19), refuse en le disant", r.error?.code === EXIT.ERROR && r.error?.reason === "not-private" && /does not say whether it is private/.test(r.error?.message ?? "") && k.keys.length === 0 && w.writes().length === 0, show(r));
    const other = markShipped(gh.watchText({ provider: "faux", space: "espace-1", id: "une-autre-horloge", everySeconds: 10800, notifies: "bob" }));
    w.set((s) => {
      s.repos[REPO] = seeded({ files: { [WATCH_FILE]: other }, workflows: { [WATCH_NAME]: { state: "active" } } });
    });
    r = await attempt(() => watch.watchSetup(st, { forge: w.forge, ...fast }));
    let s = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("un depot qui veille deja une AUTRE horloge : refuse, rien n'est remplace, et un autre depot est a nommer", r.error?.code === EXIT.ERROR && r.error?.reason === "other-clock" && /--repo/.test(r.error?.message ?? "") && k.keys.length === 0 && w.writes().length === 0, show(r));
    check("... son etat le dit de meme, avec ce qu'il veille", s.result?.watch === "other-clock" && s.result?.watches?.id === "une-autre-horloge" && /WATCH\.md#other-clock$/.test(s.result?.procedure ?? ""), show(s));
    const elsewhere = fakeClock({ provider: "autre-fournisseur" });
    s = await attempt(() => watch.watchStatus(stOf(elsewhere.mod), { forge: w.forge }));
    check("... une horloge d'un autre fournisseur, meme espace et meme nom : une autre horloge aussi", s.result?.watch === "other-clock", show(s));
    r = await attempt(() => watch.watchSetup(st, { forge: w.forge, repo: "alice/veille-de-la-seconde", ...fast }));
    track(k);
    check("... dans un autre depot, la seconde horloge a son veilleur a elle, sans toucher au premier", r.result?.out?.confirmed === true && w.created().join() === "alice/veille-de-la-seconde" && gh.readWatch(w.repo(REPO).files.get(WATCH_FILE)).id === "une-autre-horloge", show(r));
    w.set((s2) => {
      s2.repos[REPO] = seeded({ files: { [WATCH_FILE]: "name: Autre chose\non:\n  push:\n" } });
    });
    r = await attempt(() => watch.watchSetup(st, { forge: w.forge, ...fast }));
    check("un fichier de ce nom que le harnais n'a pas ecrit : refuse, jamais remplace", r.error?.code === EXIT.ERROR && r.error?.reason === "not-a-watch" && w.repo(REPO).files.get(WATCH_FILE).startsWith("name: Autre chose"), show(r));
    w.set((s2) => {
      delete s2.repos[REPO];
      s2.readable = false;
    });
    r = await attempt(() => watch.watchSetup(st, { forge: w.forge, ...fast }));
    check("une forge illisible : rien n'est cree par-dessus ce qui n'a pas pu etre lu (regle 4)", r.error?.code === EXIT.ERROR && r.error?.state === "unknown" && w.created().length === 1, show(r));
    w.set((s2) => {
      s2.readable = true;
      s2.fail = { [`GET repos/${REPO}`]: 500 };
    });
    r = await attempt(() => watch.watchSetup(st, { forge: w.forge, ...fast }));
    check("... ni quand seul son depot ne se lit pas : une erreur a reessayer, jamais « pas de depot, je le cree »", r.error?.code === EXIT.ERROR && r.error?.state === "unknown" && /Retry in a moment/.test(r.error?.message ?? "") && w.created().length === 1, show(r));
    w.set((s2) => {
      s2.fail = { "POST user/repos": 500 };
    });
    r = await attempt(() => watch.watchSetup(st, { forge: w.forge, ...fast }));
    check("un depot que la forge refuse de creer : une erreur, et aucune cle n'a ete faite pour rien", r.error?.code === EXIT.ERROR && k.keys.length === 1, show(r));
    w.set((s2) => {
      delete s2.fail;
    });

    // A repository of the usual name that the harness did not create, and that carries no watch.
    {
      const theirs = await github({ repos: { [REPO]: seeded({ description: "les notes de quelqu'un", files: { "README.md": "# notes\n" } }) } });
      const wary = fakeClock();
      const blank = await attempt(() => watch.watchSetup(stOf(wary.mod), { forge: theirs.forge, dryRun: true, ...fast }));
      const real_ = await attempt(() => watch.watchSetup(stOf(wary.mod), { forge: theirs.forge, ...fast }));
      check("un depot du nom habituel que le harnais n'a pas cree, sans veilleur : refuse a blanc comme pour de vrai, rien n'y est ecrit, aucune cle n'est faite", [blank, real_].every((x) => x.error?.code === EXIT.ERROR && x.error?.reason === "not-ours" && /--repo/.test(x.error?.message ?? "") && /WATCH\.md#repository$/.test(x.error?.procedure ?? "")) && theirs.writes().length === 0 && theirs.secretsSet().length === 0 && wary.k.keys.length === 0, `${show(blank)} ${show(real_)}`);
      const chosen = await attempt(() => watch.watchSetup(stOf(wary.mod), { forge: theirs.forge, repo: REPO, run: false, ...fast }));
      track(wary.k);
      check("... nomme par la personne, ce meme depot recoit le veilleur : c'est son choix", chosen.result?.out?.confirmed === true && theirs.created().length === 0 && theirs.repo(REPO).files.has(WATCH_FILE) && theirs.repo(REPO).files.has("README.md"), show(chosen));
      const byManifest = await github({ repos: { "alice/outils-internes": seeded({ description: "les outils de l'equipe" }) } });
      const listed = fakeClock();
      const fromManifest = await attempt(() => watch.watchSetup(stOf(listed.mod, { watchRepository: "alice/outils-internes" }), { forge: byManifest.forge, run: false, ...fast }));
      track(listed.k);
      check("... de meme quand c'est le manifeste qui le nomme", fromManifest.result?.out?.confirmed === true && fromManifest.result.out.repository === "alice/outils-internes", show(fromManifest));
      // A setup that stopped after creating the repository: the harness knows its own.
      const halfway = await github({ repos: { [REPO]: seeded({ description: W.description, files: { "README.md": "# watch\n" } }) } });
      const resumed = fakeClock();
      const again = await attempt(() => watch.watchSetup(stOf(resumed.mod), { forge: halfway.forge, run: false, ...fast }));
      track(resumed.k);
      check("un depot que le harnais a cree et qui n'a pas encore son veilleur (une mise en place interrompue) : elle reprend", again.result?.out?.confirmed === true && halfway.created().length === 0 && again.result.out.key === "made", show(again));
    }
    // A forge where nobody is signed in: the person's gesture (7).
    {
      const notReady = await github({ me: null });
      const fresh = fakeClock();
      const tried = [
        await attempt(() => watch.watchSetup(stOf(fresh.mod), { forge: notReady.forge, ...fast })),
        await attempt(() => watch.watchRun(stOf(fresh.mod), { forge: notReady.forge })),
        await attempt(() => watch.watchNotify(stOf(fresh.mod), { forge: notReady.forge })),
      ];
      check("une forge ou personne n'est connecte, pour poser un veilleur, le lancer ou s'en faire prevenir : 7, avec la marche a suivre, rien n'est cree", tried.every((x) => x.error?.code === EXIT.NOT_CONFIGURED && x.error?.reason === "forge-not-ready" && /WATCH\.md#forge$/.test(x.error?.procedure ?? "")) && notReady.created().length === 0 && fresh.k.calls.length === 0, tried.map(show).join(" "));
      const nobody = await github({ me: null, home: "atelier" });
      const unnamed = [await attempt(() => watch.watchSetup(stOf(fresh.mod), { forge: nobody.forge, ...fast })), await attempt(() => watch.watchNotify(stOf(fresh.mod), { forge: nobody.forge }))];
      check("... dans le compte d'une organisation aussi : 7, rien n'est cree ni ecrit au nom de personne", unnamed.every((x) => x.error?.code === EXIT.NOT_CONFIGURED && x.error?.reason === "forge-not-ready") && nobody.created().length === 0 && nobody.toggles().length === 0 && fresh.k.keys.length === 0, unnamed.map(show).join(" "));
      // What the clock's module ships must carry the script the contract names.
      const odd = fakeClock();
      odd.mod.watch = () => ({ files: [{ path: "autre-chose.mjs", content: "// rien\n" }], env: [], alertsOn: [] });
      const oddForge = await github();
      const refusedOdd = await attempt(() => watch.watchSetup(stOf(odd.mod), { forge: oddForge.forge, ...fast }));
      check("un module dont le veilleur ne livre pas le script que nomme le contrat : refuse, rien n'est demande a la forge", refusedOdd.error?.code === EXIT.ERROR && String(refusedOdd.error?.message).includes(contract.WATCH_SCRIPT) && oddForge.calls().length === 0 && odd.k.calls.length === 0, show(refusedOdd));
      // A repository just created that the forge does not show private.
      const open = await github({ createsPublic: true });
      const shy = fakeClock();
      const notPrivate = await attempt(() => watch.watchSetup(stOf(shy.mod), { forge: open.forge, ...fast }));
      check("un depot cree que la forge ne montre pas prive : rien de plus n'est fait, ni cle ni fichier", notPrivate.error?.code === EXIT.ERROR && notPrivate.error?.reason === "not-private" && shy.k.keys.length === 0 && open.secretsSet().length === 0 && open.writes().length === 0, show(notPrivate));
    }

    // The key is the person's to make.
    const g = await github();
    const hand = fakeClock({ handMade: true });
    r = await attempt(() => watch.watchSetup(stOf(hand.mod), { forge: g.forge, ...fast }));
    check("une cle que la personne doit faire : 7, avec la fiche du module, de quoi ouvrir la fenetre, et ce qui a deja ete fait", r.result?.code === EXIT.NOT_CONFIGURED && r.result.out.ok === false && r.result.out.key === "needed" && /SETUP\.md#read-key$/.test(r.result.out.procedure ?? "") && r.result.out.window?.item === "FAUX" && r.result.out.changed.length === 1 && /private repository/.test(r.result.out.changed[0]) && r.result.out.then === "clock.mjs watch-setup", show(r));
    check("... aucun fichier n'a ete ecrit : pas d'automatisme sans sa cle", g.writes().length === 0 && g.repo(REPO).secrets.size === 0);
    hand.k.kept = "PAS-BORNEE";
    r = await attempt(() => watch.watchSetup(stOf(hand.mod), { forge: g.forge, ...fast }));
    check("une cle rangee qui n'est pas bornee : le refus du module passe tel quel (1), elle n'est jamais posee", r.error?.code === EXIT.ERROR && r.error?.reason === "not-bounded" && g.repo(REPO).secrets.size === 0 && g.writes().length === 0, show(r));
    hand.k.kept = "cle-de-lecture-faite-a-la-main";
    track(hand.k);
    r = await attempt(() => watch.watchSetup(stOf(hand.mod), { forge: g.forge, ...fast }));
    check("... rangee et verifiee : posee dans le depot, et le veilleur est en place", r.result?.out?.confirmed === true && r.result.out.key === "filed" && g.repo(REPO).secrets.get(W.secret) === hand.k.kept, show(r));
    hand.k.kept = "cle-de-lecture-renouvelee-a-la-main";
    track(hand.k);
    r = await attempt(() => watch.watchSetup(stOf(hand.mod), { forge: g.forge, run: false, ...fast }));
    check("... renouvelee au coffre : la mise en place suivante la pose a la place de l'ancienne", r.result?.out?.key === "filed" && g.repo(REPO).secrets.get(W.secret) === hand.k.kept, show(r));
    r = await attempt(() => watch.watchSetup(stOf(hand.mod), { forge: g.forge, rotateKey: true, run: false, ...fast }));
    check("... en demander une nouvelle : c'est la personne qui la fait, 7 avec la marche a suivre, rien ne change", r.result?.code === EXIT.NOT_CONFIGURED && r.result.out.key === "needed" && r.result.out.changed.length === 0 && g.repo(REPO).secrets.get(W.secret) === hand.k.kept, show(r));
    const poor = fakeClock();
    poor.k.rights = false;
    const h = await github();
    r = await attempt(() => watch.watchSetup(stOf(poor.mod), { forge: h.forge, ...fast }));
    check("une cle du compte qui ne peut pas faire de cle : 7, avec la section de la fiche qui dit quels droits", r.result?.code === EXIT.NOT_CONFIGURED && r.result.out.key === "needed" && /SETUP\.md#watch-key$/.test(r.result.out.procedure ?? "") && h.writes().length === 0, show(r));
    check("... et ou poser a la main une cle faite a la main : le secret du depot, sur la page de la forge, jamais dans la conversation", r.result.out.secretName === W.secret && r.result.out.secretsPage === gh.secretsPage(REPO) && h.created().join() === REPO, show(r));
    // The person made the key at the provider and set the repository's secret themselves.
    h.set((s2) => {
      s2.repos[REPO].secrets[W.secret] = "(scellé)";
      (s2.repos[REPO].secretValues ??= {})[W.secret] = "cle-faite-et-posee-a-la-main";
    });
    KEYS.push("cle-faite-et-posee-a-la-main");
    r = await attempt(() => watch.watchSetup(stOf(poor.mod), { forge: h.forge, run: false, ...fast }));
    check("... une fois posee par la personne, la mise en place la trouve, la garde, et finit : rien n'est demande de plus a la cle du compte", r.result?.out?.confirmed === true && r.result.out.key === "kept" && h.repo(REPO).secrets.get(W.secret) === "cle-faite-et-posee-a-la-main" && poor.k.keys.length === 0 && h.writes().length === 4, show(r));
  }

  // ── A watch in place, read ─────────────────────────────────────────────────
  console.log("\n── L'etat d'un veilleur en place ──");
  {
    const w = await github({ home: "atelier" });
    const { mod, k } = fakeClock();
    const st = stOf(mod);
    await watch.watchSetup(st, { forge: w.forge, run: false, ...fast });
    track(k);
    let r = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("tout juste en place : en place, il veille CETTE horloge, rien a signaler", r.result?.watch === "set" && r.result.watches.id === "horloge-1" && r.result.problems.length === 0 && r.result.files.every((x) => x.state === "current") && r.result.secret === "present" && r.result.automation === "active" && r.result.private === true, show(r));
    check("... pas encore passe : au repos, jamais « silencieux »", r.result?.state === "idle" && r.result.lastRun === null, show(r));
    check("... qui est prevenu, si c'est la personne devant le poste, et a quelle condition", r.result?.notifies === "alice" && r.result.notifiesYou === true && r.result.notifications === W.notifies);
    check("... et lire l'etat n'a rien change, ni fait de cle", w.writes().length === 4 && k.keys.length === 1 && w.dispatches().length === 0);
    w.runs(ORG, [{ at: ago(40), ok: true, scheduled: true }, { at: ago(220), ok: true, scheduled: true }]);
    r = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("ses passages planifies arrivent : il tourne, et son dernier passage est dit", r.result?.state === "running" && r.result.lastRun?.ok === true && r.result.problems.length === 0, show(r));
    w.runs(ORG, [{ at: ago(60 * 9), ok: true, scheduled: true }]);
    r = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("son dernier passage planifie est en retard : le veilleur lui-meme est silencieux, et c'est dit", r.result?.state === "silent" && r.result.problems.some((p) => /watch itself is silent/.test(p)), show(r));
    const recent = ago(5);
    w.runs(ORG, [{ at: recent, ok: true, scheduled: false }, { at: ago(60 * 9), ok: true, scheduled: true }]);
    r = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("... un passage lance a la main ne compte pas pour un passage planifie", r.result?.state === "silent" && r.result.lastRun?.at === recent, show(r));
    w.runs(ORG, [{ at: ago(30), ok: false, scheduled: true }]);
    r = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("son dernier passage a ECHOUE : le veilleur alerte en ce moment, et l'etat le dit en premier lieu", r.result?.state === "running" && r.result.lastRun?.ok === false && r.result.problems.some((p) => /the last watch FAILED/.test(p)), show(r));
    w.runs(ORG, [{ at: ago(30), ok: true, scheduled: true }]);
    w.set((s) => {
      s.repos[ORG].workflows[WATCH_NAME].state = "disabled_manually";
    });
    r = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("un veilleur que la forge ne fait plus tourner : endormi, dit dans les mots du contrat, rien ne veille l'horloge", r.result?.state === "asleep" && r.result.automation === "paused" && r.result.problems.some((p) => /nothing watches the clock/.test(p)), show(r));
    w.set((s) => {
      s.repos[ORG].workflows[WATCH_NAME].state = "active";
      s.repos[ORG].secrets = {};
    });
    r = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("un depot qui ne tient plus sa cle : dit", r.result?.secret === "missing" && r.result.problems.some((p) => /does not hold its key/.test(p)), show(r));
    w.set((s) => {
      s.repos[ORG].secrets = { [W.secret]: "(scellé)" };
      s.repos[ORG].private = false;
    });
    r = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("un depot qui n'est plus prive : dit", r.result?.private === false && r.result.problems.some((p) => /is not private/.test(p)), show(r));
    w.set((s) => {
      s.repos[ORG].private = true;
      s.repos[ORG].visibilityUnsaid = true;
    });
    r = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("un depot dont la forge ne dit pas s'il est prive : dit tel, jamais tenu pour prive (C19)", r.result?.private === null && r.result.problems.some((p) => /does not say whether the watch's repository is private/.test(p)), show(r));
    w.set((s) => {
      delete s.repos[ORG].visibilityUnsaid;
      s.me = "bob";
    });
    r = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("une autre personne devant le poste : la forge previent toujours la premiere, et c'est dit", r.result?.notifies === "alice" && r.result.notifiesYou === false && r.result.problems.some((p) => /tells alice/.test(p)), show(r));
    w.set((s) => {
      s.me = "alice";
    });
    k.expiresAt = new Date(Date.now() + 12 * 86400_000).toISOString();
    r = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("une cle qui finit dans le mois : dit, avec le geste qui en refait une", r.result?.key?.expiresAt === k.expiresAt && r.result.problems.some((p) => /key ends on/.test(p) && /--rotate-key/.test(p)), show(r));
    k.expiresAt = new Date(Date.now() + 200 * 86400_000).toISOString();
    r = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("... une cle qui finit plus tard : rien a signaler", r.result?.problems.length === 0 && r.result.key.expiresAt === k.expiresAt, show(r));
    k.clock = false;
    r = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("une horloge qui ne se lit plus : l'etat du veilleur est rendu quand meme, et dit qu'il ne sait pas s'il veille CETTE horloge", r.result?.watch === "set" && r.result.key === null && r.result.files === null && r.result.problems.some((p) => /is not known/.test(p)), show(r));
    k.clock = true;
    w.set((s) => {
      s.fail = { [`GET repos/${ORG}/actions/workflows/${WATCH_NAME}/runs`]: 500 };
    });
    r = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("des passages illisibles : inconnu, jamais « en place » ni « absent »", r.result?.watch === "unknown" && r.result.reason === "unreachable" && r.result.watches?.id === "horloge-1", show(r));
    w.set((s) => {
      delete s.fail;
      s.readable = false;
    });
    r = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("une forge illisible : inconnu, jamais « en place » ni « absent »", r.result?.watch === "unknown" && r.result.reason === "unreachable", show(r));
  }

  // ── One watch now, and who is told ─────────────────────────────────────────
  console.log("\n── Un passage maintenant, et qui est prevenu ──");
  {
    const w = await github({ home: "atelier" });
    const { mod, k } = fakeClock();
    const st = stOf(mod);
    let r = await attempt(() => watch.watchRun(st, { forge: w.forge }));
    const n = await attempt(() => watch.watchNotify(st, { forge: w.forge }));
    check("sans veilleur en place : 4, avec la section qui dit comment le poser, rien n'est lance", r.error?.code === EXIT.NOT_FOUND && n.error?.code === EXIT.NOT_FOUND && /WATCH\.md#setup$/.test(r.error?.procedure ?? "") && w.dispatches().length === 0 && w.toggles().length === 0, show(r));
    await watch.watchSetup(st, { forge: w.forge, run: false, ...fast });
    track(k);
    r = await attempt(() => watch.watchRun(st, { forge: w.forge }));
    check("un passage maintenant est lance a la forge et suivi jusqu'au bout", r.result?.started === true && r.result.ok === true && w.dispatches().length === 1 && r.result.automationsPage === gh.watchPage(ORG), show(r));
    w.set((s) => {
      s.conclusion = "failure";
      s.failedLog = "##[error]vitrine/quotidien is late: its last run started at 2026-09-28T06:00:02Z, and it is due every 1 day(s).\n##[error]Process completed with exit code 1.\n";
    });
    r = await attempt(() => watch.watchRun(st, { forge: w.forge }));
    check("... un passage qui echoue dit pourquoi, avec les mots du veilleur", r.result?.ok === false && /vitrine\/quotidien is late/.test(r.result?.reason ?? ""), show(r));
    w.set((s) => {
      s.conclusion = "success";
    });
    await watch.watchRun(st, { forge: w.forge });

    const writes = w.writes().length;
    let since = w.mark();
    r = await attempt(() => watch.watchNotify(st, { forge: w.forge }));
    check("se faire prevenir quand on l'est deja : la forge le fait a sa facon (endormi puis reveille), rien n'est reecrit", r.result?.notifies === "alice" && r.result.was === "alice" && r.result.confirmed === true && w.toggles(since).map((t) => t.enabled).join() === "false,true" && w.writes().length === writes, show(r));
    w.set((s) => {
      s.me = "bob";
    });
    since = w.mark();
    r = await attempt(() => watch.watchNotify(st, { forge: w.forge }));
    const repo = w.repo(ORG);
    check("une autre personne se fait prevenir : endormi puis reveille PAR ELLE (ce que regarde cette forge), et l'automatisme la nomme", r.result?.notifies === "bob" && r.result.was === "alice" && r.result.confirmed === true && w.toggles(since).every((t) => t.by === "bob") && w.toggles(since).map((t) => t.enabled).join() === "false,true" && gh.readWatch(repo.files.get(WATCH_FILE)).notifies === "bob" && untouchedShipped(repo.files.get(WATCH_FILE)), show(r));
    check("... le reste de l'automatisme n'a pas bouge : ce qu'il veille, son horaire, et il tourne", gh.readWatch(repo.files.get(WATCH_FILE)).id === "horloge-1" && gh.readWatch(repo.files.get(WATCH_FILE)).schedule === W.schedule && repo.state === "active");
    check("... et la reponse rappelle la condition pour que la forge ecrive vraiment", r.result?.notifications === W.notifies && r.result.notificationsSetting === W.notificationsSetting && /WATCH\.md#notifications$/.test(r.result?.procedure ?? ""));
    const s = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
    check("... l'etat le dit ensuite", s.result?.notifies === "bob" && s.result.notifiesYou === true && s.result.problems.length === 0, show(s));
    // An automation edited by hand is never rewritten, and is left awake.
    w.file(ORG, WATCH_FILE, repo.files.get(WATCH_FILE).replace("timeout-minutes: 10", "timeout-minutes: 5"));
    w.set((s2) => {
      s2.me = "alice";
    });
    since = w.mark();
    r = await attempt(() => watch.watchNotify(st, { forge: w.forge }));
    check("un automatisme retouche a la main : refuse avant de rien demander a la forge, jamais reecrit", r.error?.code === EXIT.ERROR && r.error?.reason === "edited" && w.toggles(since).length === 0, show(r));
    await watch.watchSetup(st, { forge: w.forge, replaceCustomised: true, run: false, ...fast });
    w.set((s2) => {
      s2.lost = [`PUT repos/${ORG}/actions/workflows/${WATCH_NAME}/enable`];
    });
    r = await attempt(() => watch.watchNotify(st, { forge: w.forge }));
    check("un automatisme que la forge ne montre pas reveille : une erreur qui dit que rien ne veille l'horloge, jamais « fait »", r.error?.code === EXIT.ERROR && /Nothing watches the clock until then/.test(r.error?.message ?? "") && w.repo(ORG).state === "disabled_manually", show(r));
  }
  {
    // The forge refuses to put the watch to sleep, or to wake it.
    const w = await github();
    const { mod, k } = fakeClock();
    const st = stOf(mod);
    await watch.watchSetup(st, { forge: w.forge, run: false, ...fast });
    track(k);
    const writes = w.writes().length;
    w.set((s) => {
      s.fail = { [`PUT repos/${REPO}/actions/workflows/${WATCH_NAME}/disable`]: 500 };
    });
    let r = await attempt(() => watch.watchNotify(st, { forge: w.forge }));
    check("une forge qui refuse de changer qui elle previent : une erreur, relue, il veille toujours, rien n'est reecrit", r.error?.code === EXIT.ERROR && /still runs/.test(r.error?.message ?? "") && w.repo(REPO).state === "active" && w.writes().length === writes, show(r));
    w.set((s) => {
      s.fail = { [`PUT repos/${REPO}/actions/workflows/${WATCH_NAME}/enable`]: 500 };
    });
    r = await attempt(() => watch.watchNotify(st, { forge: w.forge }));
    check("une forge qui refuse de le reveiller : l'erreur dit que rien ne veille l'horloge, et ou le reveiller", r.error?.code === EXIT.ERROR && /could not be woken/.test(r.error?.message ?? "") && /Nothing watches the clock until then/.test(r.error?.message ?? "") && /WATCH\.md#notifications$/.test(r.error?.procedure ?? "") && w.repo(REPO).state === "disabled_manually", show(r));
    w.set((s) => {
      delete s.fail;
    });
  }

  // ── The administrator's harness: the organisation's watch, with the organisation's key ──
  console.log("\n── Le veilleur de l'organisation, avec la cle de l'organisation ──");
  {
    const ORG_KEY = "jeton-de-l-organisation-de-recette";
    KEYS.push(ORG_KEY);
    const w = await github({ me: "personne-du-poste", tokens: { [ORG_KEY]: "admin-de-l-atelier" } });
    await w.open({ home: "atelier", identity: "organisation", credential: () => ORG_KEY });
    const { mod, k } = fakeClock();
    const r = await attempt(() => watch.watchSetup(stOf(mod), { forge: w.forge, ...fast }));
    track(k);
    const calls = w.calls();
    check("il vit dans le compte de l'organisation, cree dans son espace, et previent la personne de la cle", r.result?.out?.confirmed === true && r.result.out.repository === ORG && w.created().join() === ORG && r.result.out.notifies === "admin-de-l-atelier" && r.result.out.firstRun?.ok === true, show(r));
    check("... chaque geste porte la cle de l'organisation, aucun n'est fait avec la session de la machine (regle 12)", calls.length > 0 && calls.every((c) => c.token === "(jeton)" && c.by === "admin-de-l-atelier"), JSON.stringify(calls.filter((c) => c.token !== "(jeton)" || c.by !== "admin-de-l-atelier").map((c) => c.args)));
    // The vault closed: the key cannot be read. Its own code, never a forge that could not be read.
    const closed = () => {
      throw new ProviderError(EXIT.LOCKED, "The vault is closed: open it, then retry.");
    };
    await w.open({ home: "atelier", identity: "organisation", credential: closed });
    const locked = [await attempt(() => watch.watchStatus(stOf(mod), { forge: w.forge })), await attempt(() => watch.watchSetup(stOf(mod), { forge: w.forge, ...fast })), await attempt(() => watch.watchNotify(stOf(mod), { forge: w.forge }))];
    check("un coffre ferme : son code (2) pour lire, poser ou s'en faire prevenir, jamais « inconnu » ni « personne n'est connecte »", locked.every((x) => x.error?.code === EXIT.LOCKED), locked.map(show).join(" "));
    // ... or one that closes on the way: the first read went through, the next one meets it.
    let reads = 0;
    const closing = () => {
      reads += 1;
      return reads > 1 ? closed() : ORG_KEY;
    };
    await w.open({ home: "atelier", identity: "organisation", credential: closing });
    const shut = await attempt(() => watch.watchSetup(stOf(fakeClock().mod), { forge: w.forge, repo: "atelier/veille-du-coffre", ...fast }));
    check("... un coffre qui se ferme en chemin : son code aussi, et rien n'est cree", shut.error?.code === EXIT.LOCKED && reads > 1 && !w.created().includes("atelier/veille-du-coffre"), show(shut));
  }

  // ── Another forge: the watch follows its module ────────────────────────────
  console.log("\n── Une autre forge : le veilleur suit son module (son depot, ses fichiers, son pas, sa facon de prevenir) ──");
  {
    const w = await github();
    const { module: mem, state: ms } = memoryForge({ me: "alice" });
    ms.account = null;
    const fg = await forgeFacade.openForge({ projectDir: WORK, module: mem, credential: () => null, identity: "session" });
    const { mod, k } = fakeClock();
    const st = stOf(mod);
    let r = await attempt(() => watch.watchSetup(st, { forge: fg, ...fast }));
    track(k);
    const name = `alice/${mem.meta.watch.repository}`;
    const repo = () => ms.repos.get(name.toLowerCase());
    check("son depot est celui que nomme SA forge, cree prive avec SA description", r.result?.out?.confirmed === true && r.result.out.repository === name && repo()?.private === true && repo().description === mem.meta.watch.description, show(r));
    check("... ses fichiers la ou elle range les siens : les scripts dans son dossier avec SON contexte, l'automatisme dans SA forme, relu par elle", repo()?.files.has(`${mem.meta.ciLayout.scripts}/${contract.WATCH_SCRIPT}`) && repo().files.get(`${mem.meta.ciLayout.scripts}/${mem.ciFiles()[0].path}`)?.content === mem.ciFiles()[0].content && mem.ciFiles()[0].content !== gh.ciFiles()[0].content && repo().files.has(mem.watchPath()) && mem.readWatch(repo().files.get(mem.watchPath()).content)?.id === "horloge-1" && untouchedShipped(repo().files.get(mem.watchPath()).content), [...(repo()?.files.keys() ?? [])].join(" "));
    check("... sa cle sous le nom de secret que SON automatisme lit, et CE passage lance et suivi par elle", repo()?.secrets.get(mem.meta.watch.secret) === k.keys[0] && ms.calls.some(([v]) => v === "runWatch") && r.result.out.firstRun?.ok === true && r.result.out.automationsPage === mem.watchPage(name));
    r = await attempt(() => watch.watchSetup(st, { forge: fg, dryRun: true, schedule: "*/5 * * * *", ...fast }));
    check("un horaire plus serre que le pas de SA forge est refuse, dans ses chiffres a elle", r.error?.code === EXIT.ERROR && new RegExp(`every ${mem.meta.scheduler.minIntervalSeconds / 60} minutes at the shortest`).test(r.error?.message ?? ""), show(r));
    // Another person takes it over: they name the repository, which is not in their own account.
    ms.me = "bob";
    r = await attempt(() => watch.watchNotify(st, { forge: fg, repo: name }));
    check("se faire prevenir passe par SA forge, a sa facon, et l'automatisme nomme la personne", r.result?.notifies === "bob" && r.result.confirmed === true && ms.calls.some(([v]) => v === "notifyMe") && mem.readWatch(repo().files.get(mem.watchPath()).content)?.notifies === "bob", show(r));
    const s = await attempt(() => watch.watchStatus(st, { forge: fg, repo: name }));
    check("son etat se relit chez elle, avec ce qu'elle dit de qui elle previent", s.result?.watch === "set" && s.result.notifications === mem.meta.watch.notifies && s.result.problems.length === 0, show(s));
    ms.stuckAsleep = true;
    r = await attempt(() => watch.watchNotify(st, { forge: fg, repo: name }));
    check("... un reveil que SA forge ne montre pas : rien ne veille l'horloge, et c'est dit", r.error?.code === EXIT.ERROR && /Nothing watches the clock until then/.test(r.error?.message ?? ""), show(r));
    ms.stuckAsleep = false;
    check("... et l'outil de GitHub n'a pas ete appele une seule fois", w.calls().length === 0);
    const bare = await forgeFacade.openForge({ projectDir: WORK, module: { ...mem, meta: { ...mem.meta, watch: undefined, unsupported: { ...mem.meta.unsupported, watchText: "scripts/forge/providers/memoire/SETUP.md#watch" } }, watchText: undefined }, credential: () => null, identity: "session" });
    const none = await attempt(() => watch.watchStatus(st, { forge: bare }));
    const noSetup = await attempt(() => watch.watchSetup(st, { forge: bare, ...fast }));
    check("une forge dont le module ne porte pas de veilleur : son etat le dit, et le poser sort 6, avec SA procedure", none.result?.watch === "unsupported" && /memoire\/SETUP\.md#watch$/.test(none.result?.procedure ?? "") && noSetup.error?.code === EXIT.UNSUPPORTED, `${show(none)} ${show(noSetup)}`);
    // The clock's script speaks to the forge's automation through the forge's context: a forge that
    // ships none could only run a script that fails.
    const mute = await forgeFacade.openForge({ projectDir: WORK, module: { ...mem, ciFiles: undefined }, credential: () => null, identity: "session" });
    const noContext = await attempt(() => watch.watchSetup(st, { forge: mute, repo: "alice/veille-sans-contexte", ...fast }));
    check("... ni une forge qui ne livre pas le contexte dont le script de l'horloge a besoin : 6, rien n'est cree", noContext.error?.code === EXIT.UNSUPPORTED && !ms.repos.has("alice/veille-sans-contexte"), show(noContext));
  }

  // ── A forge that keeps the watch's schedule apart from its file (lot 7, 5f-4b) ──
  console.log("\n── Une forge qui garde la planification a part de son fichier (5f-4b) ──");
  {
    const { module: mem, state: ms } = memoryForge({ me: "alice" });
    ms.account = null;
    ms.schedulesApart = true;
    const ROOT_FILE = ".forge/racine.yml";
    ms.ciRoot = { path: ROOT_FILE, content: markShipped("inclut: .forge/automations\n"), keeps: (t) => t.includes(".forge/automations"), procedure: "scripts/forge/providers/memoire/SETUP.md#racine" };
    const fg = await forgeFacade.openForge({ projectDir: WORK, module: mem, credential: () => null, identity: "session" });
    const { mod, k } = fakeClock();
    const st = stOf(mod);
    const name = `alice/${mem.meta.watch.repository}`;
    const repo = () => ms.repos.get(name.toLowerCase());
    const FILE = mem.watchPath().split("/").pop();
    let r = await attempt(() => watch.watchSetup(st, { forge: fg, ...fast }));
    track(k);
    const made = repo()?.schedules?.get(FILE);
    check(
      "le veilleur s'ecrit, et sa planification est faite a la forge, au nom de qui agit : confirme, et lance une fois",
      r.result?.out?.confirmed === true && r.result.out.armed === true && made?.owner === "alice" && made?.schedule === mem.readWatch(repo()?.files.get(mem.watchPath())?.content)?.schedule && r.result.out.firstRun?.ok === true && r.result.out.changed.includes("the watch's schedule, at the forge"),
      show(r),
    );
    const written = ms.calls.filter(([v, at]) => v === "putFile" && at === name).map(([, , path]) => path);
    check("... avec le fichier que lit la forge, ecrit en dernier : rien ne tourne avant que tout y soit", repo()?.files.get(ROOT_FILE)?.content === ms.ciRoot.content && written.at(-1) === ROOT_FILE && written.indexOf(mem.watchPath()) >= 0 && written.indexOf(mem.watchPath()) < written.indexOf(ROOT_FILE), written.join(" "));
    repo().schedules.delete(FILE);
    const s = await attempt(() => watch.watchStatus(st, { forge: fg, repo: name }));
    check("un veilleur dont la forge ne garde aucune planification : dit, avec ce qui la refait", s.result?.watch === "set" && s.result.automation === "unarmed" && s.result.problems.some((p) => /keeps no schedule/.test(p) && /watch-setup/.test(p)), show(s));
    r = await attempt(() => watch.watchSetup(st, { forge: fg, repo: name, run: false, ...fast }));
    check("... le poser de nouveau la refait, sans rien reecrire d'autre", r.result?.out?.confirmed === true && repo()?.schedules?.has(FILE) && r.result.out.changed.join() === "the watch's schedule, at the forge", show(r));
    r = await attempt(() => watch.watchSetup(st, { forge: fg, repo: name, run: false, ...fast }));
    check("... et une planification deja en place n'est pas dite changee", r.result?.out?.confirmed === true && r.result.out.changed.length === 0, show(r));

    // The root file of the person's own.
    repo().files.set(ROOT_FILE, { content: "la mienne, sans rien inclure\n", sha: "racine-1" });
    const puts = ms.calls.filter(([v]) => v === "putFile").length;
    r = await attempt(() => watch.watchSetup(st, { forge: fg, repo: name, run: false, ...fast }));
    check(
      "un fichier racine a la personne qui n'inclut pas le dossier : rien n'est ecrit, ce qu'il faut y ajouter est dit",
      r.error?.reason === "root-not-including" && /SETUP\.md#racine$/.test(r.error?.procedure ?? "") && repo().files.get(ROOT_FILE)?.content === "la mienne, sans rien inclure\n" && ms.calls.filter(([v]) => v === "putFile").length === puts,
      show(r),
    );
    repo().files.set(ROOT_FILE, { content: "la mienne\ninclut: .forge/automations\n", sha: "racine-2" });
    r = await attempt(() => watch.watchSetup(st, { forge: fg, repo: name, run: false, replaceCustomised: true, ...fast }));
    check("... celui qui l'inclut est garde, meme quand la personne demande de remplacer ce qu'elle a modifie", r.result?.out?.confirmed === true && repo().files.get(ROOT_FILE)?.content === "la mienne\ninclut: .forge/automations\n", show(r));

    // The names of a forge's accounts.
    r = await attempt(() => watch.watchSetup(st, { forge: fg, repo: "jean.dupont/veille_horloge", dryRun: true, ...fast }));
    check("un compte a point et un depot a tiret bas sont des noms de la forge", r.result?.out?.repository === "jean.dupont/veille_horloge", show(r));
    r = await attempt(() => watch.watchSetup(st, { forge: fg, repo: "atelier/equipe/veille", dryRun: true, ...fast }));
    check("... un sous-groupe ne l'est que chez une forge qui imbrique ses comptes", r.error?.code === EXIT.ERROR && /not a repository's name/.test(r.error?.message ?? ""), show(r));
    const nested = await forgeFacade.openForge({ projectDir: WORK, module: { ...mem, meta: { ...mem.meta, nestedOwners: true } }, credential: () => null, identity: "session" });
    r = await attempt(() => watch.watchSetup(st, { forge: nested, repo: "atelier/equipe/veille", dryRun: true, ...fast }));
    check("... et chez elle, il l'est", r.result?.out?.repository === "atelier/equipe/veille", show(r));
    const odd = [];
    for (const n of ["../veille", "alice/veille.git", "alice/ veille", "alice", "-alice/veille"]) {
      const x = await attempt(() => watch.watchSetup(st, { forge: nested, repo: n, dryRun: true, ...fast }));
      if (x.error?.code !== EXIT.ERROR) odd.push(n);
    }
    check("... jamais rien qu'une commande lirait autrement, ni un nom qui n'en est pas un", odd.length === 0, odd.join(" | "));
  }

  // ── Through the facade ─────────────────────────────────────────────────────
  console.log("\n── Par la facade de l'horloge ──");
  {
    const w = await github();
    const { mod, k } = fakeClock();
    const full = { ...mod, configure() {}, meta: { ...mod.meta } };
    const go = (argv, extra = {}) => facade.runCli(argv, { module: full, credential: () => null, forge: w.forge, patienceMs: 0, ...extra });
    let r = said(await go(["watch-status"]));
    check("watch-status rend l'etat avec le nom de l'horloge", r.code === 0 && r.out.provider === "faux" && r.out.watch === "absent" && r.out.repository === REPO, JSON.stringify(r));
    r = said(await go(["watch-setup", "--dry-run"]));
    check("watch-setup --dry-run dit et ne change rien", r.code === 0 && r.out.dryRun === true && w.created().length === 0 && k.keys.length === 0, JSON.stringify(r.out));
    r = said(await go(["watch-setup", "--dry-run=false"]));
    const asValue = said(await go(["watch-setup", "--repo", "--dry-run"]));
    check("un essai a blanc mal ecrit est refuse, rien n'est lance (--dry-run=false, --repo --dry-run)", r.code === 1 && asValue.code === 1 && w.created().length === 0 && k.keys.length === 0, `${JSON.stringify(r.out)} ${JSON.stringify(asValue.out)}`);
    r = said(await go(["watch-setup", "--repo", "alice/veille", "--schedule", "5 */2 * * *", "--no-run"]));
    track(k);
    check("watch-setup, avec son depot et son horaire : en place, sans passage", r.code === 0 && r.out.confirmed === true && r.out.repository === "alice/veille" && r.out.schedule === "5 */2 * * *" && w.dispatches().length === 0, JSON.stringify(r.out));
    r = said(await go(["watch-run", "--repo", "alice/veille"]));
    check("watch-run lance un passage", r.code === 0 && r.out.started === true && w.dispatches().length === 1, JSON.stringify(r.out));
    r = said(await go(["watch-notify", "--repo", "alice/veille"]));
    check("watch-notify passe par la facade", r.code === 0 && r.out.notifies === "alice", JSON.stringify(r.out));
    r = said(await go(["watch-setup", "--repo", "alice/veille", "--rotate-key", "--no-run"]));
    track(k);
    check("--rotate-key fait une nouvelle cle", r.code === 0 && r.out.key === "rotated", JSON.stringify(r.out));
    w.file("alice/veille", WATCH_FILE, w.repo("alice/veille").files.get(WATCH_FILE).replace("timeout-minutes: 10", "timeout-minutes: 5"));
    r = said(await go(["watch-setup", "--repo", "alice/veille", "--no-run"]));
    const keptAsIs = r.out.customised?.join() === WATCH_FILE && !untouchedShipped(w.repo("alice/veille").files.get(WATCH_FILE));
    r = said(await go(["watch-setup", "--repo", "alice/veille", "--replace-customised", "--no-run"]));
    check("--replace-customised remplace un automatisme retouche a la main, que la facade garde sans ce drapeau", keptAsIs && r.code === 0 && r.out.customised.length === 0 && untouchedShipped(w.repo("alice/veille").files.get(WATCH_FILE)), JSON.stringify(r.out));
    const hand = fakeClock({ handMade: true });
    r = said(await facade.runCli(["watch-setup", "--no-run"], { module: { ...hand.mod, configure() {} }, credential: () => null, forge: w.forge, patienceMs: 0 }));
    check("une cle que la personne doit faire : la facade sort 7, avec de quoi ouvrir la fenetre", r.code === EXIT.NOT_CONFIGURED && r.out.key === "needed" && r.out.window?.field === "read_key", JSON.stringify(r));
    const bare = { meta: { provider: "sans-veilleur", displayName: "Sans", unsupported: { watch: "scripts/clock/providers/sans-veilleur/SETUP.md#watch" } }, configure() {} };
    r = said(await facade.runCli(["watch-setup"], { module: bare, credential: () => null, forge: w.forge }));
    check("une horloge sans veilleur : la facade sort 6, avec sa fiche", r.code === EXIT.UNSUPPORTED && /SETUP\.md#watch$/.test(r.out.procedure ?? ""), JSON.stringify(r));
    const g = await github({ scopes: "repo" });
    r = said(await facade.runCli(["watch-setup"], { module: { ...fakeClock().mod, configure() {} }, credential: () => null, forge: g.forge }));
    check("une connexion qui ne peut pas ecrire d'automatisme : 7, et le geste qui lui en donne le droit est dans la reponse", r.code === EXIT.NOT_CONFIGURED && r.out.writeRight === W.writeRight, JSON.stringify(r));
  }

  // ── The whole chain, with a module this harness ships ──────────────────────
  console.log("\n── Toute la chaine, avec un module que livre ce harnais ──");
  {
    const moduleDir = join(ROOT, "scripts", "clock", "providers", "scaleway-jobs");
    if (!existsSync(join(moduleDir, "watch", "clock-watch.mjs"))) {
      console.log("     (ce harnais ne livre aucun module d'horloge qui ait un veilleur : la chaine entiere se joue dans les deux autres)");
    } else {
      const mod = await load("scripts", "clock", "providers", "scaleway-jobs", "index.mjs");
      const { fakeScalewayAccount } = await load("tests", "fixtures", "fake-scaleway-account.mjs");
      const { fakeScalewayHost } = await load("tests", "fixtures", "fake-scaleway-host.mjs");
      const { fakeScalewayJobs } = await load("tests", "fixtures", "fake-scaleway-jobs.mjs");
      const account = fakeScalewayAccount({ caller: { rights: ["iam", "projects"] } });
      const jobs = fakeScalewayJobs({ account, host: fakeScalewayHost({ account }) });
      KEYS.push(account.callerKey.secretAccessKey);
      mod.configure({ credential: () => ({ accessKeyId: account.callerKey.accessKeyId, secretKey: account.callerKey.secretAccessKey }), options: { pollSeconds: 0, pollTimes: 2, retryDelays: [0] }, fetchImpl: jobs.fetch, projectDir: WORK });
      await mod.setup({});
      await mod.register({ project: "vitrine", task: "horaire", kind: "route", schedule: "7 * * * *", url: "https://vitrine.example/api/cron/horaire" });
      const definition = [...jobs.definitions.values()][0];
      jobs.ran(definition.id, { at: ago(20) });
      const w = await github();
      const st = { provider: mod.meta.provider, displayName: mod.meta.displayName, module: mod, options: {}, projectDir: WORK };
      const r = await attempt(() => watch.watchSetup(st, { forge: w.forge, run: false, ...fast }));
      const repo = w.repo(REPO);
      const filed = repo?.secrets.get(W.secret);
      if (filed) KEYS.push(filed);
      const automation = gh.readWatch(repo?.files.get(WATCH_FILE) ?? "");
      const clockProject = [...account.projects.values()].find((p) => p.name === "clock-hypervibe");
      check("le veilleur d'une vraie horloge se pose : sa cle faite par le module, ses trois fichiers et celui de la forge, son automatisme", r.result?.out?.confirmed === true && r.result.out.key === "made" && typeof filed === "string" && filed !== account.callerKey.secretAccessKey && [...repo.files.keys()].filter((p) => p.startsWith(LAYOUT.scripts)).length === 4, show(r));
      check("... l'automatisme dit l'horloge que le module dit etre la sienne", automation?.provider === "scaleway-jobs" && automation.space === clockProject.id && automation.id === "fr-par", JSON.stringify(automation));
      const s = await attempt(() => watch.watchStatus(st, { forge: w.forge }));
      check("... et son etat se relit : en place, sur CETTE horloge, avec le jour ou sa cle finit", s.result?.watch === "set" && s.result.problems.length === 0 && typeof s.result.key?.expiresAt === "string", show(s));

      // What is in the repository, run as the forge runs it: its scripts, its secret, and the
      // identifiers its automation carries. Nothing comes from the harness's own folders.
      const dir = join(WORK, "depot", LAYOUT.scripts);
      mkdirSync(dir, { recursive: true });
      for (const [path, content] of repo.files) if (path.startsWith(`${LAYOUT.scripts}/`)) writeFileSync(join(WORK, "depot", path), content, "utf8");
      const server = createServer(async (req, res) => {
        const headers = {};
        for (const [name, v] of Object.entries(req.headers)) if (typeof v === "string") headers[name] = v;
        const answer = await jobs.fetch(`https://api.scaleway.com${req.url}`, { method: req.method, headers });
        res.writeHead(answer.status, { "content-type": "application/json" }).end(await answer.text());
      });
      await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
      const play = (env) =>
        new Promise((done) => {
          const given = { ...process.env, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost", HYPERVIBE_CLOCK_API: `http://127.0.0.1:${server.address().port}`, [TOKEN]: filed, [SPACE]: automation.space, [ID]: automation.id, [contract.WATCH_ENV.every]: String(automation.everySeconds), [contract.WATCH_ENV.since]: "", ...env };
          delete given.GITHUB_STEP_SUMMARY;
          const child = spawn(process.execPath, [join(WORK, "depot", SCRIPT)], { env: given, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
          let out = "";
          child.stdout.on("data", (c) => (out += c));
          child.on("close", (code) => done({ code, out }));
        });
      try {
        let run = await play();
        check("ce que le depot porte tourne, avec la cle que le depot tient et ce que dit son automatisme : le veilleur lit l'horloge, et la trouve a l'heure", run.code === 0 && /The clock runs: vitrine\/horaire/.test(run.out), JSON.stringify(run));
        for (const x of jobs.runs.values()) Object.assign(x, { created_at: ago(300), started_at: ago(300) });
        run = await play();
        check("... et quand l'horloge se tait, ce meme veilleur echoue et dit laquelle de ses taches est en retard", run.code === 1 && /::error::vitrine\/horaire is late/.test(run.out), JSON.stringify(run));
      } finally {
        server.closeAllConnections?.();
        await new Promise((ok) => server.close(() => ok()));
      }
    }
  }

  // ── What the source holds ──────────────────────────────────────────────────
  console.log("\n── Ce que tiennent le fichier et sa fiche ──");
  {
    const source = readFileSync(join(ROOT, "scripts", "clock", "watch.mjs"), "utf8");
    const sheet = readFileSync(join(ROOT, "scripts", "clock", "WATCH.md"), "utf8");
    const PROVIDER_WORDS = /cloudflare|wrangler|workers\.dev|scaleway|github|\bgh\b|neon|vercel|brevo|resend|supabase/i;
    check("watch.mjs ne nomme ni fournisseur d'horloge ni forge", !PROVIDER_WORDS.test(source), PROVIDER_WORDS.exec(source)?.[0]);
    check("... sa fiche non plus : les noms a dire viennent des reponses", !PROVIDER_WORDS.test(sheet), PROVIDER_WORDS.exec(sheet)?.[0]);
    check("... et ni l'un ni l'autre ne decrit le geste d'une forge pour prevenir quelqu'un : c'est le verbe de son module", !/put (?:the watch )?to sleep, then wakes?|asleep, then awake|wakes it last|woke it last/i.test(source) && !/puts the watch to sleep, then wakes it|woke it last/i.test(sheet), (/puts the watch to sleep, then wakes it|woke it last/i.exec(sheet) ?? /put (?:the watch )?to sleep, then wakes?|asleep, then awake|wakes it last|woke it last/i.exec(source))?.[0]);
    const cited = [...new Set([...source.matchAll(/\$\{SHEET\}#([a-z0-9-]+)/g)].map((m) => m[1]))];
    const lost = cited.filter((a) => !sheet.includes(`{#${a}}`));
    check("chaque marche a suivre pointe vers une section de la fiche du veilleur", cited.length >= 5 && lost.length === 0 && source.includes('const SHEET = "scripts/clock/WATCH.md";'), lost.join(", "));
    check("le fichier ne lit ni n'ecrit rien sur le poste, et n'affiche rien", !/from "node:(?:fs|child_process|os)"/.test(source) && !/console\.(?:log|error|warn)|process\.std(?:out|err)/.test(source));
    check("il ne retire jamais rien a la forge : ni depot, ni fichier, ni secret", !/deleteSecret|removeFile|deleteRepository|archiveRepository|repo(?:sitory)?\.delete|"DELETE"/.test(source));
    check("les seules cles qu'il retire sont les anciennes, apres une rotation rangee", (source.match(/removeWatchAccess\(/g) ?? []).length === 1 && /removeWatchAccess\(\{ oldKeysOnly: true \}\)/.test(source));
    check("la forge ne lui vient que du module ouvert par sa facade : aucune fonction d'une forge en particulier", !/\bshipped\.(?!openForge\b)\w+/.test(source), /\bshipped\.(?!openForge\b)\w+/.exec(source)?.[0]);
  }

  // ── No key, ever, in an answer, nor in an argument ─────────────────────────
  console.log("\n── Regle 2 ──");
  {
    if (existsSync(STATE)) ARGS.push(...readFakeState(STATE).calls.map((c) => JSON.stringify(c.args)));
    const all = SAID.join("\n");
    const leaked = KEYS.filter((v) => all.includes(v));
    check("aucune reponse ne porte une cle du veilleur, ni celle du compte, ni celle de l'organisation", KEYS.length >= 6 && leaked.length === 0, `${KEYS.length} cles, ${leaked.length} dans une reponse`);
    const argued = KEYS.filter((v) => ARGS.some((a) => a.includes(v)));
    check("... ni aucun argument donne a l'outil de la forge : une cle passe par son entree, jamais par sa ligne de commande", ARGS.length > 100 && argued.length === 0, `${ARGS.length} appels, ${argued.length} cles en argument`);
  }
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) process.exit(1);
