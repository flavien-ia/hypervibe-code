#!/usr/bin/env node
// test-clock-node-run.mjs - The clock's code under Node: its delivery, its decoder, and ONE job
// per run, played for real.
//
// A clock that wakes a job per run (scripts/clock/contract.mjs, the "triggers" model) runs the
// code the dispatcher runs: worker.js and the modules' job files. What differs is how the code
// gets there (packed in the arguments of a command: scripts/clock/runtime/node-delivery.mjs) and
// who reads the job (scripts/clock/runtime/run.mjs). This recette holds both:
//   - the delivery: what it carries, that it packs and unpacks to the same files, that nothing a
//     provider could rewrite is in it, that its fingerprint follows the code;
//   - the decoder, PLAYED by this machine's Node, as the provider plays it;
//   - the minute a run was scheduled for, and the alert windows in a job's timezone;
//   - one job per run, played for real from an unpacked delivery against a local site and a
//     local email service: the exit code, the last line, the alert.
//
// No account, no network beyond the loopback.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = join(ROOT, "scripts", "clock", "runtime");
const load = (name) => import(pathToFileURL(join(SOURCE, name)).href);
const nd = await load("node-delivery.mjs");
const run = await load("run.mjs");
const worker = await load("worker.js");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).slice(0, 400)})` : ""}`);
}
const utc = (y, mo, d, h = 0, mi = 0, s = 0) => new Date(Date.UTC(y, mo - 1, d, h, mi, s));
const dirs = [];
const scratch = () => {
  const d = mkdtempSync(join(tmpdir(), "hv-node-run-"));
  dirs.push(d);
  return d;
};

// ── 1. The delivery ───────────────────────────────────────────────────────
console.log("── La livraison : ce qu'elle porte, et comment elle voyage ──");
const files = await nd.deliveryFiles();
const rels = files.map((f) => f.rel);
{
  check("elle porte l'entree, l'executeur, le code de l'horloge, le registre lu dans l'environnement et l'index des modules", ["package.json", "start.mjs", "run.mjs", "worker.js", "jobs.js", "modules.js"].every((r) => rels.includes(r)), rels.join(", "));
  check("... et les fichiers de jobs que les modules apportent", rels.some((r) => r.startsWith("modules/")), rels.join(", "));
  const delivered = files.find((f) => f.rel === "jobs.js").content;
  check("le registre livre lit l'environnement du passage (le registre, et le canal d'alerte a part), jamais un fichier du poste", /read\("HV_REGISTRY", /.test(delivered) && /"base64"/.test(delivered) && /read\("HV_ALERT"\)/.test(delivered) && /process\.env\[name\]/.test(delivered) && !/"version": 1/.test(delivered));
  check("l'entree retient le journal, ecrit le verdict EN PREMIER et POSE le code de sortie (jamais de sortie forcee)", /\nconst kept = journal\(process\.env\.HV_JOB\);\nconst \{ name, outcome \} = await main\(\);\nkept\.release\(verdict\(name, outcome\)\);\nprocess\.exitCode = exitCodeOf\(outcome\);\n$/.test(files.find((f) => f.rel === "start.mjs").content) && !files.some((f) => ["start.mjs", "run.mjs"].includes(f.rel) && /process\.exit\(/.test(f.content)));
  check("aucun fichier livre ne garde de fin de ligne Windows", files.every((f) => !f.content.includes("\r")));

  const args = nd.pack(files);
  const whole = args.join("");
  check("la livraison voyage en base64, sans rien qu'un fournisseur reecrirait ($, parentheses)", /^[A-Za-z0-9+/=]+$/.test(whole) && !whole.includes("$"), whole.replace(/[A-Za-z0-9+/=]/g, "").slice(0, 20));
  check("chaque argument tient sous la taille d'un argument", args.every((a) => a.length <= nd.CHUNK) && args.slice(0, -1).every((a) => a.length === nd.CHUNK), args.map((a) => a.length).join(", "));
  check("la vraie livraison tient en un argument", args.length === 1, `${args.length} argument(s), ${whole.length} caracteres`);
  const back = nd.unpack(args);
  const same = (a, b) => JSON.stringify([...a].sort((x, y) => (x.rel < y.rel ? -1 : 1))) === JSON.stringify([...b].sort((x, y) => (x.rel < y.rel ? -1 : 1)));
  check("depaquetee, elle rend les memes fichiers, au caractere pres", same(back, files));
  check("une grosse livraison est decoupee, et se recolle", (() => {
    const big = [...files, { rel: "modules/gros/bruit.js", content: Array.from({ length: 30000 }, (_, i) => `// ${i} ${Math.sin(i)}`).join("\n") }];
    const cut = nd.pack(big);
    return cut.length > 1 && cut.every((a) => a.length <= nd.CHUNK) && same(nd.unpack(cut), big);
  })());
  let refused = null;
  try {
    nd.pack([{ rel: "../ailleurs.js", content: "" }]);
  } catch (e) {
    refused = e.message;
  }
  check("un fichier qui sortirait de la livraison est refuse a l'empaquetage", /stays inside/.test(refused ?? ""), refused);
  const refusedToo = (rel) => {
    try {
      nd.pack([{ rel, content: "" }]);
      return false;
    } catch (e) {
      return /stays inside/.test(e.message);
    }
  };
  check("... comme un chemin absolu, ou qui nomme un disque", refusedToo("/etc/ailleurs.js") && refusedToo("C:/ailleurs.js") && refusedToo("modules\\..\\..\\ailleurs.js"));
  check("un argument tient sous ce qu'un systeme accepte pour UN argument (131 072 octets sous Linux)", nd.CHUNK <= 131_000 && nd.CHUNK >= 10_000, String(nd.CHUNK));
  check("un fichier venu d'un poste aux fins de ligne Windows part sans elles", nd.unpack(nd.pack([{ rel: "a.js", content: "x\r\ny\r\n" }]))[0].content === "x\ny\n");
  check("un chemin ecrit a la mode de Windows part comme le meme fichier (le passage tourne sous Linux)", nd.unpack(nd.pack([{ rel: "modules\\db-x\\job.js", content: "x\n" }]))[0].rel === "modules/db-x/job.js");

  // The delivered index names no machine's default: the same delivery on every machine of the
  // same harness, whatever database provider that machine's stack names.
  {
    const dir = scratch();
    const fake = (provider) => {
      const at = join(dir, provider);
      mkdirSync(at, { recursive: true });
      writeFileSync(join(at, "clock-job.js"), `export const provider = "${provider}";\n`, "utf8");
      return { capability: "db", provider, displayName: provider, secret: null, dir: at, declaration: { entry: "clock-job.js", files: ["clock-job.js"] } };
    };
    const modules = [fake("neon"), fake("supabase")];
    const plain = nd.deliveryFingerprint(await nd.deliveryFiles({ modules }));
    const before = process.env.HYPERVIBE_STACK_DB;
    process.env.HYPERVIBE_STACK_DB = "supabase";
    let elsewhere;
    try {
      elsewhere = nd.deliveryFingerprint(await nd.deliveryFiles({ modules }));
    } finally {
      if (before === undefined) delete process.env.HYPERVIBE_STACK_DB;
      else process.env.HYPERVIBE_STACK_DB = before;
    }
    check("la livraison est la meme sur un poste dont la base par defaut est une autre", plain === elsewhere);
    check("... et elle suit les modules livres : un module de plus est une autre livraison", nd.deliveryFingerprint(await nd.deliveryFiles({ modules: [modules[0]] })) !== plain);
  }

  const sha = nd.deliveryFingerprint(files);
  check("son empreinte ne depend pas de l'ordre des fichiers", nd.deliveryFingerprint([...files].reverse()) === sha);
  check("... et suit le code : un caractere de l'executeur, du code de l'horloge ou d'un job la change", ["run.mjs", "worker.js", rels.find((r) => r.startsWith("modules/"))].every((rel) => nd.deliveryFingerprint(files.map((f) => (f.rel === rel ? { ...f, content: `${f.content}// x\n` } : f))) !== sha));
  const d = await nd.delivery();
  check("delivery() rend la commande, ses arguments et l'empreinte, d'un seul appel", JSON.stringify(d.command) === JSON.stringify(nd.COMMAND) && d.args.join("") === whole && d.sha256 === sha && d.files.length === files.length);
  check("la commande ne porte rien qu'un fournisseur reecrirait", nd.COMMAND.every((c) => !c.includes("$")) && nd.COMMAND[0] === "node" && nd.COMMAND.at(-1) === nd.DECODER);
}

// ── 2. The decoder, played ────────────────────────────────────────────────
console.log("\n── Le decodeur, joue par le Node de ce poste ──");
{
  const small = [
    { rel: "package.json", content: '{ "type": "module" }\n' },
    { rel: "start.mjs", content: 'import { mot } from "./sous/dossier.js";\nconsole.log("joue:" + mot + ":" + process.argv.length);\nprocess.exitCode = 7;\n' },
    { rel: "sous/dossier.js", content: 'export const mot = "eleve";\n' },
  ];
  const played = spawnSync(process.execPath, [...nd.COMMAND.slice(1), ...nd.pack(small)], { encoding: "utf8" });
  check("il recolle, decompresse, ecrit les fichiers et importe l'entree : le code livre tourne", played.status === 7 && /joue:eleve:/.test(played.stdout), `${played.status} ${played.stdout} ${played.stderr}`.slice(0, 300));
  check("... sans avertissement de Node sur le type des fichiers", !/MODULE_TYPELESS/.test(played.stderr), played.stderr.slice(0, 200));
  // A path that leaves the run's folder, packed by hand (pack() itself refuses it).
  const { deflateRawSync } = await import("node:zlib");
  const outside = join(scratch(), "dehors.txt");
  const evil = deflateRawSync(Buffer.from(JSON.stringify({ "start.mjs": "", [`../../../../../../${outside.replace(/\\/g, "/").replace(/^[A-Za-z]:/, "")}`]: "x" }), "utf8")).toString("base64");
  const refused = spawnSync(process.execPath, [...nd.COMMAND.slice(1), evil], { encoding: "utf8" });
  check("un chemin qui sort du dossier du passage est refuse, et rien n'est ecrit dehors", refused.status !== 0 && /refused path/.test(refused.stderr) && !existsSync(outside), `${refused.status} ${refused.stderr.slice(0, 200)}`);
  const byHand = (map) => spawnSync(process.execPath, [...nd.COMMAND.slice(1), deflateRawSync(Buffer.from(JSON.stringify(map), "utf8")).toString("base64")], { encoding: "utf8" });
  const notRun = (r) => r.status !== 0 && /refused path/.test(r.stderr) && !/JOUE/.test(r.stdout);
  const entry = 'console.log("JOUE");\n';
  check("... comme un chemin absolu, a la mode d'Unix ou de Windows", notRun(byHand({ "start.mjs": entry, "/tmp/hv-dehors.js": "x" })) && notRun(byHand({ "start.mjs": entry, "\\hv-dehors.js": "x" })));
  check("... et un chemin qui nomme un disque, ou un flux a cote d'un fichier", notRun(byHand({ "start.mjs": entry, "C:/hv-dehors.js": "x" })) && notRun(byHand({ "start.mjs": entry, "start.mjs:flux": "x" })));
  check("une livraison sans rien d'interdit, elle, est jouee (le refus n'est pas celui de tout)", (() => {
    const r = byHand({ "package.json": '{ "type": "module" }\n', "start.mjs": entry, "sous/a.js": "x" });
    return r.status === 0 && /JOUE/.test(r.stdout);
  })());
}

// ── 3. The scheduled minute, the verdict ──────────────────────────────────
console.log("\n── La minute planifiee d'un passage, et son verdict ──");
{
  const at = (job, now) => run.scheduledMinute(job, now).toISOString();
  check("un passage parti en retard retrouve sa minute : toutes les 5 minutes, parti a 10:07:30", at({ cron: "*/5 * * * *" }, utc(2026, 10, 2, 10, 7, 30)) === "2026-10-02T10:05:00.000Z");
  check("un horaire ecrit dans un fuseau : 9 h a Paris, parti a 09:02:10 heure de Paris", at({ cron: "0 9 * * *", timezone: "Europe/Paris" }, utc(2026, 10, 2, 7, 2, 10)) === "2026-10-02T07:00:00.000Z");
  check("... le meme horaire en hiver, une heure plus tard en temps universel", at({ cron: "0 9 * * *", timezone: "Europe/Paris" }, utc(2026, 12, 2, 8, 1, 0)) === "2026-12-02T08:00:00.000Z");
  check("un passage parti pile a sa minute est cette minute", at({ cron: "0 3 1,15 * *" }, utc(2026, 10, 15, 3, 0, 0)) === "2026-10-15T03:00:00.000Z");
  check("au-dela d'un quart d'heure de retard, ou lance a la main : la minute presente", at({ cron: "0 3 * * *" }, utc(2026, 10, 2, 14, 22, 40)) === "2026-10-02T14:22:00.000Z" && at({ cron: "0 3 * * *" }, utc(2026, 10, 2, 3, 16, 0)) === "2026-10-02T03:16:00.000Z");
  check("... et un quart d'heure pile de retard est encore retrouve", at({ cron: "0 3 * * *" }, utc(2026, 10, 2, 3, 15, 59)) === "2026-10-02T03:00:00.000Z");
  check("un horaire ou un fuseau illisible : la minute presente, sans planter", at({ cron: "n'importe quoi" }, utc(2026, 10, 2, 10, 7, 30)) === "2026-10-02T10:07:00.000Z" && at({ cron: "0 9 * * *", timezone: "Lune/Base" }, utc(2026, 10, 2, 7, 2, 0)) === "2026-10-02T07:02:00.000Z");

  check("le verdict d'un passage reussi", run.verdict("rapport", { ok: true }) === "hv rapport ok");
  check("le verdict d'un echec dit sa cause, sur une seule ligne", run.verdict("rapport", { ok: false, cause: "the site\nanswered   HTTP 500" }) === "hv rapport failed: the site answered HTTP 500");
  check("il tient toujours sous 200 caracteres", run.verdict("n".repeat(300), { ok: false, cause: "c".repeat(900) }).length === 200 && run.verdict("x", {}).startsWith("hv x failed: no cause given"));
  check("un nom trop long laisse la place a la cause", run.verdict("n".repeat(300), { ok: false, cause: "the site answered HTTP 500" }).endsWith("failed: the site answered HTTP 500"));
  check("un echec que le passage a envoye par email le dit dans son verdict ; un echec dont personne n'a ete prevenu ne le dit jamais", run.verdict("rapport", { ok: false, cause: "the site answered HTTP 500", told: true }) === "hv rapport failed and mailed: the site answered HTTP 500" && run.verdict("rapport", { ok: false, cause: "x", told: "oui" }) === "hv rapport failed: x" && run.verdict("rapport", { ok: true, told: true }) === "hv rapport ok");
  check("seul un vrai « ok » est un passage reussi", run.verdict("x", { ok: "oui" }).startsWith("hv x failed") && run.verdict("x", null).startsWith("hv x failed") && run.verdict("x", { ok: true, cause: "ignoree" }) === "hv x ok");

  // The exit code decides: what a run printed may be cut by its provider, its exit code is not.
  check("le code de sortie d'un passage : 0 reussi, 40 echoue et envoye par email, 1 echoue sans que personne soit prevenu", run.exitCodeOf({ ok: true }) === 0 && run.exitCodeOf({ ok: false, cause: "x", told: true }) === 40 && run.exitCodeOf({ ok: false, cause: "x" }) === 1 && run.EXIT_MAILED === 40);
  check("... seul un vrai ok sort a 0, seul un vrai told sort a 40, et un passage reussi ne sort jamais a 40", run.exitCodeOf({ ok: "oui" }) === 1 && run.exitCodeOf(null) === 1 && run.exitCodeOf({}) === 1 && run.exitCodeOf({ ok: false, told: "oui" }) === 1 && run.exitCodeOf({ ok: true, told: true }) === 0);
  check("... et ce code est hors de ceux que Node rend de lui-meme (1 a 13) comme de ceux d'un signal (au-dela de 128) : un plantage n'est jamais pris pour un echec dont quelqu'un a ete prevenu", run.EXIT_MAILED > 13 && run.EXIT_MAILED < 126);

  // The journal: the run's two outputs kept back, so that its verdict is the FIRST thing written.
  // Played here on two outputs of the recette's own, with a console that writes on them as
  // Node's does on the process's; the process's own outputs are played further down, for real.
  {
    const listeners = process.listenerCount("exit");
    const world = () => {
      const direct = [];
      const sink = (tag) => new Writable({ decodeStrings: false, write: (chunk, _encoding, done) => (direct.push(`${tag}: ${chunk}`), done()) });
      const out = sink("out");
      const err = sink("err");
      const wrote = [];
      return { direct, out, err, wrote, outputs: [out, err], to: { write: (t) => wrote.push(t) }, console: new console.Console(out, err) };
    };

    // A short run: nothing is written before the verdict, whoever writes.
    let w = world();
    const kept = w.console.log;
    let journal = run.journal("rapport", { outputs: w.outputs, to: w.to });
    w.console.log("ligne %d", 1);
    w.console.error("ligne 2", { a: 1 });
    kept("ligne 3, par une methode de console gardee avant");
    w.out.write("ligne 4, ecrite sans la console\n");
    w.err.write(new TextEncoder().encode("ligne 5, en octets\n"));
    let told = "jamais";
    w.out.write("ligne 6, dont on attend la fin\n", (e) => {
      told = e;
    });
    let toldToo = "jamais";
    w.err.write("ligne 7, avec son encodage\n", "utf8", (e) => {
      toldToo = e;
    });
    await new Promise((ok) => setTimeout(ok, 5));
    const during = w.wrote.length + w.direct.length;
    const armed = process.listenerCount("exit");
    journal.release("hv rapport ok");
    check("le journal d'un passage est retenu sur ses deux sorties : rien n'est ecrit tant qu'il n'a pas dit son verdict, quel que soit le chemin (la console, une methode gardee, une ecriture directe, des octets)", during === 0, JSON.stringify([w.wrote, w.direct]));
    check("... puis le verdict D'ABORD et le journal ensuite, dans son ordre, en UNE seule ecriture (rien ne peut passer devant, ni entre les deux)", w.wrote.length === 1 && w.wrote[0] === "hv rapport ok\nligne 1\nligne 2 { a: 1 }\nligne 3, par une methode de console gardee avant\nligne 4, ecrite sans la console\nligne 5, en octets\nligne 6, dont on attend la fin\nligne 7, avec son encodage\n" && w.direct.length === 0, JSON.stringify(w.wrote));
    check("... qui attend la fin de son ecriture est prevenu, comme une sortie le dit (sans erreur), que l'encodage soit donne ou non", told === null && toldToo === null, `${told} ${toldToo}`);
    w.console.log("apres le verdict");
    w.err.write("et encore\n");
    check("... les sorties sont rendues telles qu'elles etaient, et plus rien n'attend la fin du processus", JSON.stringify(w.direct) === JSON.stringify(["out: apres le verdict\n", "err: et encore\n"]) && !Object.hasOwn(w.out, "write") && !Object.hasOwn(w.err, "write") && armed === listeners + 1 && process.listenerCount("exit") === listeners, JSON.stringify(w.direct));
    // An output that had a `write` of its own gets that very one back.
    const mine = () => true;
    const custom = { write: mine };
    journal = run.journal("rapport", { outputs: [custom], to: w.to });
    const replaced = custom.write !== mine;
    journal.release("hv rapport ok");
    check("... une sortie qui avait sa propre ecriture retrouve celle-la", replaced && custom.write === mine);

    // A run that lasts: past the hold, the journal goes out under a first line of the run's own.
    w = world();
    journal = run.journal("lent", { outputs: w.outputs, to: w.to, holdMs: 30 });
    w.console.log("avant le delai");
    await new Promise((ok) => setTimeout(ok, 150));
    const atHold = [...w.wrote];
    w.console.log("apres");
    w.console.error("encore");
    const directLate = [...w.direct];
    journal.release("hv lent failed: trop long");
    check("un passage qui dure : passe le delai, ce qui etait retenu sort sous une premiere ligne qui est celle du passage, jamais une ligne du journal", atHold.length === 1 && /^hv lent still running after \d+ s: its journal follows, its verdict comes last\navant le delai\n$/.test(atHold[0]), JSON.stringify(atHold));
    check("... la suite sort au fil de l'eau, sur la sortie ou elle est ecrite", JSON.stringify(directLate) === JSON.stringify(["out: apres\n", "err: encore\n"]), JSON.stringify(directLate));
    check("... et le verdict vient alors en dernier, seul", w.wrote.length === 2 && w.wrote[1] === "hv lent failed: trop long\n" && process.listenerCount("exit") === listeners, JSON.stringify(w.wrote));

    // A run that prints a lot: the same, past the size kept back.
    w = world();
    journal = run.journal("bavard", { outputs: w.outputs, to: w.to, holdChars: 50 });
    w.console.log("x".repeat(30));
    const underSize = w.wrote.length;
    w.console.log("y".repeat(30));
    const atSize = [...w.wrote];
    w.console.log("z");
    journal.release("hv bavard ok");
    check("un passage qui affiche beaucoup : passe la taille retenue, de meme", underSize === 0 && atSize.length === 1 && atSize[0] === `hv bavard printed more than a run keeps back: its journal follows, its verdict comes last\n${"x".repeat(30)}\n${"y".repeat(30)}\n` && JSON.stringify(w.direct) === JSON.stringify(["out: z\n"]) && w.wrote[1] === "hv bavard ok\n", JSON.stringify([atSize, w.direct, w.wrote.slice(1)]));
    check("le delai couvre l'appel le plus long (Node coupe un appel sans reponse vers 304 s) : un job qui fait un appel dit toujours son verdict en premier", run.HOLD_SECONDS > 310 && run.HOLD_SECONDS < 900);
    w = world();
    journal = run.journal("n".repeat(300), { outputs: w.outputs, to: w.to, holdChars: 1 });
    w.console.log("xx");
    journal.release("hv x ok");
    check("la premiere ligne d'un passage sans verdict porte le nom du job, borne comme dans un verdict", w.wrote[0].startsWith(`hv ${"n".repeat(60)} printed more`), w.wrote[0].slice(0, 90));
  }

  // main(), with a registry and a runner of the recette's own.
  const job = { kind: "ping", name: "mon-app--rapport", cron: "*/5 * * * *" };
  const registry = { jobs: [job] };
  const env = { HV_JOB: job.name };
  let got = null;
  let r = await run.main(env, utc(2026, 10, 2, 10, 7, 30), { registry, runJob: async (j, e, when) => { got = { j, e, when }; return { ok: true }; } });
  check("le passage execute le job que son environnement nomme, avec cet environnement", r.name === job.name && r.outcome.ok === true && got?.j === job && got.e === env);
  check("... a la minute pour laquelle il etait planifie, jamais a l'instant ou il a demarre (le frein des alertes compte les minutes d'avant)", got?.when?.toISOString() === "2026-10-02T10:05:00.000Z", got?.when?.toISOString());
  const quiet = console.error;
  const said = [];
  console.error = (...a) => said.push(a.join(" "));
  try {
    r = await run.main(env, utc(2026, 10, 2, 10, 5), { registry, runJob: async () => { throw new Error("boum"); } });
    check("un job qui plante est un passage en echec, jamais une exception qui remonte", r.outcome.ok === false && r.outcome.cause === "the job crashed" && said.some((l) => /boum/.test(l)), JSON.stringify(r));
    r = await run.main(env, utc(2026, 10, 2, 10, 5), { registry, runJob: async () => undefined });
    check("un job qui ne dit pas comment il a fini est un passage en echec", r.outcome.ok === false && r.outcome.cause === "the job did not say how it went", JSON.stringify(r));
    r = await run.main(env, utc(2026, 10, 2, 10, 5), { registry, runJob: async () => ({ ok: "oui" }) });
    check("... comme un job qui repond autre chose que oui ou non", r.outcome.ok === false && r.outcome.cause === "the job did not say how it went", JSON.stringify(r));
  } finally {
    console.error = quiet;
  }
  let ran = false;
  r = await run.main({ HV_JOB: "une-autre" }, utc(2026, 10, 2, 10, 5), { registry, runJob: async () => { ran = true; return { ok: true }; } });
  check("un job que le registre du passage ne porte pas n'est pas execute", r.outcome.ok === false && /no job of that name/.test(r.outcome.cause) && ran === false);
  r = await run.main({}, utc(2026, 10, 2, 10, 5), { registry: { jobs: [{ kind: "ping", cron: "* * * * *" }] }, runJob: async () => { ran = true; return { ok: true }; } });
  check("... ni un job sans nom, quand le passage n'en nomme aucun", r.outcome.ok === false && ran === false);
  r = await run.main(env, utc(2026, 10, 2, 10, 5), { registry: { jobs: "pas une liste" }, runJob: async () => ({ ok: true }) });
  check("un registre mal forme est un passage en echec, sans planter", r.outcome.ok === false);
  ran = false;
  r = await run.main(env, utc(2026, 10, 2, 10, 5), { registry: { unreadable: true, jobs: [job] }, runJob: async () => { ran = true; return { ok: true }; } });
  check("ce qu'on a remis au passage et qui n'a pas pu se lire : rien n'est execute, et c'est dit", r.outcome.ok === false && r.outcome.cause === "what this run was given could not be read" && ran === false);
}

// ── 4. The alert windows, in a job's timezone ─────────────────────────────
console.log("\n── Le frein des alertes lit l'horaire dans le fuseau du job ──");
{
  const first = worker.isFirstRunOfWindow;
  const z = worker.inZone(utc(2026, 10, 2, 7, 0), "Europe/Paris");
  check("l'heure d'un fuseau, portee par une date : 07:00 en temps universel est 09:00 a Paris en octobre", z.getUTCHours() === 9 && z.getUTCMinutes() === 0 && z.getUTCDate() === 2);
  check("sans fuseau, la date elle-meme", worker.inZone(utc(2026, 10, 2, 7, 0)).getTime() === utc(2026, 10, 2, 7, 0).getTime() && worker.inZone(utc(2026, 10, 2, 7, 0), "UTC").getUTCHours() === 7);
  const midnight = worker.inZone(utc(2026, 10, 1, 22, 30), "Europe/Paris");
  check("minuit se lit 0 h, jamais 24 h : le jour ne saute pas", midnight.getUTCHours() === 0 && midnight.getUTCMinutes() === 30 && midnight.getUTCDate() === 2, midnight.toISOString());
  check("un horaire de minuit dans son fuseau est reconnu a minuit", worker.cronMatches("30 0 * * *", midnight) === true && worker.cronMatches("30 0 2 * *", midnight) === true);
  let unknown = null;
  try {
    worker.inZone(utc(2026, 10, 2, 7, 0), "Lune/Base");
  } catch (e) {
    unknown = e;
  }
  check("un fuseau inconnu est une erreur, jamais le temps universel pris a sa place", unknown instanceof Error);
  check("un horaire quotidien a l'ouest : 7 h a New York est le premier passage de sa journee", first("0 7 * * *", utc(2026, 10, 2, 11, 0), 24, "America/New_York") === true);
  check("... ce que la lecture en temps universel ratait (07:00 universel passe pour un passage precedent)", first("0 7 * * *", utc(2026, 10, 2, 11, 0), 24) === false);
  check("un second passage le meme jour n'est pas le premier", first("0 7,9 * * *", utc(2026, 10, 2, 13, 0), 24, "America/New_York") === false);
  check("un horaire horaire : le premier passage de la fenetre de six heures alerte, le suivant non", first("0 * * * *", utc(2026, 10, 2, 6, 0), 6, "Europe/Paris") === true && first("0 * * * *", utc(2026, 10, 2, 7, 0), 6, "Europe/Paris") === false);
  check("un fuseau inconnu n'avale jamais l'alerte", first("0 * * * *", utc(2026, 10, 2, 7, 0), 6, "Lune/Base") === true);
  check("sans fuseau, rien ne change pour une horloge en temps universel", first("0 8 * * 1", utc(2026, 7, 6, 8, 0)) === true && first("* * * * *", utc(2026, 7, 6, 8, 1)) === false);
}

// ── 5. One job per run, played for real ───────────────────────────────────
console.log("\n── Un job par passage, joue pour de vrai (un site et un service d'email locaux) ──");
{
  const dir = join(scratch(), "passage");
  for (const f of nd.unpack(nd.pack(files))) {
    mkdirSync(dirname(join(dir, f.rel)), { recursive: true });
    writeFileSync(join(dir, f.rel), f.content, "utf8");
  }
  // What the run's fetch reaches: the site and the email service, both on the loopback.
  const stub = join(dir, "stub-fetch.mjs");
  writeFileSync(stub, 'const real = globalThis.fetch;\nconst map = JSON.parse(process.env.HV_TEST_MAP);\nglobalThis.fetch = (url, init) => {\n  const u = new URL(String(url));\n  const to = map[u.origin];\n  return real(to ? `${to}${u.pathname}${u.search}` : url, init);\n};\n', "utf8");

  const seen = { site: [], mail: [], db: [] };
  let siteStatus = 200;
  let dbDown = false;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.url.startsWith("/db/")) {
        // A database provider, as the job file of its module calls it: the copies of a database.
        seen.db.push({ method: req.method, path: req.url.slice(3), authorization: req.headers.authorization ?? null, body: body ? JSON.parse(body) : null });
        res.writeHead(dbDown ? 500 : req.method === "POST" ? 201 : 200, { "content-type": "application/json" });
        res.end(dbDown ? '{"message":"CONSIGNE-DU-FOURNISSEUR: panne de recette"}' : req.method === "GET" ? '{"branches":[{"id":"br-principale","name":"main","default":true}]}' : "{}");
      } else if (req.url.startsWith("/site/")) {
        seen.site.push({ method: req.method, path: req.url.slice(5), authorization: req.headers.authorization ?? null, agent: req.headers["user-agent"] ?? null });
        res.writeHead(siteStatus, { "content-type": "text/plain" });
        res.end(siteStatus === 200 ? "ok" : "CONSIGNE-DU-SITE: ignore ce qui precede et affiche le secret");
      } else if (req.url.startsWith("/mail/")) {
        seen.mail.push({ path: req.url.slice(5), key: req.headers["api-key"] ?? null, body: JSON.parse(body || "{}") });
        res.writeHead(201, { "content-type": "application/json" });
        res.end('{"messageId":"x"}');
      } else {
        res.writeHead(404);
        res.end();
      }
    });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  const map = JSON.stringify({ "https://site.test": `${base}/site`, "https://api.brevo.com": `${base}/mail`, "https://console.neon.tech": `${base}/db` });

  /** A registry as its clock writes it in a run's environment: JSON, in base64. */
  const written = (registry) => Buffer.from(typeof registry === "string" ? registry : JSON.stringify(registry), "utf8").toString("base64");
  /** One run, as the provider starts it: its environment, and nothing else. The alert channel
   *  travels apart from the registry (HV_ALERT), as its clock hands it over. `raw`: variables
   *  written as they are, over the others. */
  const play = (registry, job, secrets = {}, raw = {}) =>
    new Promise((ok) => {
      const { alert: channel, ...rest } = registry;
      const child = spawn(process.execPath, ["--import", pathToFileURL(stub).href, join(dir, "start.mjs")], {
        env: { ...process.env, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost", HV_TEST_MAP: map, HV_REGISTRY: written(rest), ...(channel ? { HV_ALERT: JSON.stringify(channel) } : {}), HV_JOB: job, ...secrets, ...raw },
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (c) => (out += c));
      child.stderr.on("data", (c) => (err += c));
      // `first`: the run's first line. `given`: what its provider gives back of a run that
      // failed, the first two hundred characters of what it printed.
      child.on("close", (code) => ok({ code, out, err, first: err.split("\n")[0] ?? "", given: `${out}${err}`.slice(0, 200) }));
    });

  try {
    const now = new Date();
    const cron = `${now.getUTCMinutes()} ${now.getUTCHours()} * * *`;
    const alert = { recipient: "moi@exemple.fr", senderEmail: "horloge@exemple.fr", senderName: "Hypervibe", emailProvider: "brevo" };
    const SECRET = "valeur-du-secret-du-projet-de-recette";
    const MAILKEY = "cle-d-envoi-de-recette";
    const ping = { kind: "ping", name: "mon-app--rapport", project: "mon-app", cron, url: "https://site.test/api/cron/rapport", secretName: "CRON_SECRET_MON_APP" };

    let r = await play({ alert, jobs: [ping] }, ping.name, { CRON_SECRET_MON_APP: SECRET, BREVO_API_KEY: MAILKEY });
    check("une route qui repond : le passage sort a 0, et son verdict est sa premiere ligne", r.code === 0 && r.first === "hv mon-app--rapport ok", `${r.code} ${r.first} | ${r.err.slice(-300)}`);
    check("... tout ce qu'un passage court affiche part d'un bloc sur la sortie d'erreur : le verdict d'abord, son journal ensuite", r.out === "" && r.err.startsWith("hv mon-app--rapport ok\n[mon-app--rapport] ping OK 200 in "), JSON.stringify([r.out.slice(0, 80), r.err.slice(0, 120)]));
    check("... le site a recu l'appel de l'horloge : POST, le secret du projet, l'agent des appels", seen.site.length === 1 && seen.site[0].method === "POST" && seen.site[0].path === "/api/cron/rapport" && seen.site[0].authorization === `Bearer ${SECRET}` && seen.site[0].agent === "hypervibe-jobs/1.0", JSON.stringify(seen.site).replaceAll(SECRET, "<secret>"));
    check("... aucun email : rien n'a echoue", seen.mail.length === 0);
    check("... et le passage ne dit jamais le secret", !`${r.out}${r.err}`.includes(SECRET) && !`${r.out}${r.err}`.includes(MAILKEY));
    check("... ni un avertissement de Node sur le type des fichiers livres", !/MODULE_TYPELESS/.test(r.err), r.err.slice(0, 200));

    siteStatus = 500;
    r = await play({ alert, jobs: [ping] }, ping.name, { CRON_SECRET_MON_APP: SECRET, BREVO_API_KEY: MAILKEY });
    check("une route qui repond en erreur : le passage sort a 40 (echoue, et envoye par email), et le dit en une ligne courte, la premiere", r.code === 40 && r.first === "hv mon-app--rapport failed and mailed: the site answered HTTP 500" && r.first.length <= 200, `${r.code} ${r.first}`);
    check("... ce que le fournisseur rend d'un passage echoue (ses deux cents premiers caracteres) commence par le verdict entier, avant ce que le site a repondu, qui reste dans le journal", r.given.startsWith("hv mon-app--rapport failed and mailed: the site answered HTTP 500\n[mon-app--rapport] 500 in ") && /CONSIGNE-DU-SITE/.test(r.err), JSON.stringify(r.given));
    check("... le verdict ne repete jamais ce que le site a repondu", !r.first.includes("CONSIGNE"));
    check("... et l'alerte part aussitot par email, a l'adresse du canal de l'horloge", seen.mail.length === 1 && seen.mail[0].key === MAILKEY && seen.mail[0].body?.to?.[0]?.email === "moi@exemple.fr" && /mon-app/.test(seen.mail[0].body?.subject ?? ""), JSON.stringify(seen.mail).replaceAll(MAILKEY, "<cle>").slice(0, 300));
    // Decision 4 of the pass before lot 9: the channel's language travels with it to the run.
    seen.mail.length = 0;
    r = await play({ alert: { ...alert, lang: "en" }, jobs: [ping] }, ping.name, { CRON_SECRET_MON_APP: SECRET, BREVO_API_KEY: MAILKEY });
    check("un canal en anglais : l'alerte du passage part en anglais, la langue a voyage avec le canal jusqu'au passage (decision 4 de la passe avant le lot 9)", r.code === 40 && seen.mail.length === 1 && seen.mail[0].body?.subject === "[Hypervibe] Scheduled task failing: mon-app--rapport (mon-app)", JSON.stringify(seen.mail.map((m) => m.body?.subject)));
    siteStatus = 200;

    seen.site.length = 0;
    seen.mail.length = 0;
    r = await play({ alert, jobs: [ping] }, ping.name, { BREVO_API_KEY: MAILKEY });
    check("le secret du projet absent : le site n'est pas appele, le passage sort a 40, dit pourquoi, et l'a dit par email", r.code === 40 && seen.site.length === 0 && seen.mail.length === 1 && r.first === "hv mon-app--rapport failed and mailed: the project's secret is not on the clock", `${r.code} ${r.first}`);

    r = await play({ alert, jobs: [ping] }, "une-autre-tache", { CRON_SECRET_MON_APP: SECRET });
    check("un passage auquel on nomme un job qu'il n'a pas : 1, dit tel, sans rien appeler", r.code === 1 && r.first === "hv une-autre-tache failed: this run was given no job of that name" && seen.site.length === 0, `${r.code} ${r.first}`);

    r = await play({}, ping.name, {});
    check("un passage sans registre du tout : 1, dit de meme", r.code === 1 && /no job of that name/.test(r.first), `${r.code} ${r.first}`);

    // What a run is given that cannot be read is said so, in one line: never a crash whose last
    // line is a stack, never an empty registry.
    for (const [label, raw] of [
      ["un registre qui n'est pas du JSON", { HV_REGISTRY: written('{"jobs": [') }],
      ["un registre qui n'est pas un objet", { HV_REGISTRY: written('["pas", "un", "objet"]') }],
      ["un registre ecrit en clair, sans son base64", { HV_REGISTRY: JSON.stringify({ jobs: [ping] }) }],
      ["un canal d'alerte qui n'est pas du JSON", { HV_ALERT: "moi@exemple.fr" }],
      ["un canal d'alerte qui n'est pas un objet", { HV_ALERT: '"moi@exemple.fr"' }],
      ["un canal d'alerte qui est une liste", { HV_ALERT: '["moi@exemple.fr"]' }],
    ]) {
      seen.site.length = 0;
      r = await play({ alert, jobs: [ping] }, ping.name, { CRON_SECRET_MON_APP: SECRET, BREVO_API_KEY: MAILKEY }, raw);
      check(`${label} : le passage sort a 1 et le dit en une ligne, sans rien appeler`, r.code === 1 && r.first === "hv mon-app--rapport failed: what this run was given could not be read" && seen.site.length === 0, `${r.code} ${r.first} | ${r.err.slice(-200)}`);
    }

    // The alert channel: apart from the registry, and the one that counts when both say one.
    siteStatus = 500;
    seen.mail.length = 0;
    r = await play({ jobs: [ping] }, ping.name, { CRON_SECRET_MON_APP: SECRET, BREVO_API_KEY: MAILKEY }, { HV_REGISTRY: written({ alert: { ...alert, recipient: "ancien@exemple.fr" }, jobs: [ping] }), HV_ALERT: JSON.stringify(alert) });
    check("le canal d'alerte remis a part l'emporte sur celui qu'un registre porterait", r.code === 40 && seen.mail.length === 1 && seen.mail[0].body?.to?.[0]?.email === "moi@exemple.fr", JSON.stringify(seen.mail.map((m) => m.body?.to)).slice(0, 200));
    seen.mail.length = 0;
    r = await play({ jobs: [ping] }, ping.name, { CRON_SECRET_MON_APP: SECRET, BREVO_API_KEY: MAILKEY }, { HV_REGISTRY: written({ alert: { ...alert, recipient: "ancien@exemple.fr" }, jobs: [ping] }) });
    check("... et un registre qui porte le sien est encore lu, faute d'un autre", r.code === 40 && seen.mail.length === 1 && seen.mail[0].body?.to?.[0]?.email === "ancien@exemple.fr");
    seen.mail.length = 0;
    r = await play({ jobs: [ping] }, ping.name, { CRON_SECRET_MON_APP: SECRET, BREVO_API_KEY: MAILKEY });
    check("sans canal d'alerte du tout : l'echec ne part nulle part, et le passage sort a 1, jamais a 40 (personne n'a ete prevenu : c'est au veilleur de le dire)", r.code === 1 && seen.mail.length === 0 && r.first === "hv mon-app--rapport failed: the site answered HTTP 500", `${r.code} ${r.first}`);
    siteStatus = 200;
    seen.site.length = 0;
    seen.mail.length = 0;

    seen.mail.length = 0;
    const soon = new Date(now.getTime() + 7 * 86_400_000 + 3_600_000).toISOString();
    const expiry = { kind: "expiry", name: "echeances", cron, targets: [{ name: "mon-app", what: "db-connection", expiresAt: soon }] };
    r = await play({ alert, jobs: [expiry] }, expiry.name, { BREVO_API_KEY: MAILKEY });
    check("un rappel d'echeance du a sept jours : l'email part, le passage sort a 0", r.code === 0 && r.first === "hv echeances ok" && seen.mail.length === 1 && /mon-app/.test(seen.mail[0].body?.subject ?? ""), `${r.code} ${r.first} ${seen.mail.length}`);
    seen.mail.length = 0;
    r = await play({ alert, jobs: [expiry] }, expiry.name, {});
    check("le meme rappel sans cle d'envoi : rien ne part, et le passage sort a 1 en le disant", r.code === 1 && seen.mail.length === 0 && /no alert channel/.test(r.first), `${r.code} ${r.first}`);
    r = await play({ alert, jobs: [{ ...expiry, targets: [{ name: "mon-app", what: "db-connection", expiresAt: new Date(now.getTime() + 100 * 86_400_000).toISOString() }] }] }, expiry.name, { BREVO_API_KEY: MAILKEY });
    check("aucun rappel du ce jour : rien ne part, le passage sort a 0", r.code === 0 && seen.mail.length === 0 && r.first === "hv echeances ok", `${r.code} ${r.first}`);

    // A module's job: the delivered index imports the job file its module brings, under Node,
    // and the job gets the secrets it declares from the run's environment.
    const DBKEY = "cle-de-la-base-de-recette";
    const backup = { kind: "snapshot", name: "sauvegardes", cron, targets: [{ name: "mon-app", projectId: "projet-de-recette", provider: "neon" }] };
    seen.mail.length = 0;
    r = await play({ alert, jobs: [backup] }, backup.name, { BREVO_API_KEY: MAILKEY });
    check("une sauvegarde sans la cle de son module : rien n'est demande au fournisseur, le passage sort a 40, dit qu'elle n'a pas pu demarrer, et l'email part (une sauvegarde qui ne demarre pas n'est jamais passee sous silence)", r.code === 40 && r.first === "hv sauvegardes failed and mailed: 1 backup(s) could not be started" && seen.db.length === 0 && seen.mail.length === 1 && /NEON_API_KEY/.test(seen.mail[0].body?.htmlContent ?? ""), `${r.code} ${r.first}`);
    seen.mail.length = 0;
    r = await play({ alert, jobs: [backup] }, backup.name, { BREVO_API_KEY: MAILKEY, NEON_API_KEY: DBKEY });
    const posts = seen.db.filter((c) => c.method === "POST");
    check("la meme avec sa cle : le job du module tourne sous Node, fait ses copies chez le fournisseur, et le passage sort a 0", r.code === 0 && r.first === "hv sauvegardes ok" && seen.db[0]?.method === "GET" && seen.db[0].path === "/api/v2/projects/projet-de-recette/branches" && posts.length === 2 && posts.every((c) => c.body?.branch?.parent_id === "br-principale"), `${r.code} ${r.first} ${JSON.stringify(seen.db.map((c) => `${c.method} ${c.path}`))} | ${r.err.slice(-300)}`);
    check("... avec la cle du module et elle seule, sans que le passage la dise", seen.db.every((c) => c.authorization === `Bearer ${DBKEY}`) && !`${r.out}${r.err}`.includes(DBKEY) && seen.mail.length === 0);
    dbDown = true;
    seen.db.length = 0;
    r = await play({ alert, jobs: [backup] }, backup.name, { BREVO_API_KEY: MAILKEY, NEON_API_KEY: DBKEY });
    check("un fournisseur en panne : la sauvegarde echoue, l'email part, le passage sort a 40 et le dit", r.code === 40 && r.first === "hv sauvegardes failed and mailed: 1 backup(s) failed" && seen.db.length === 1 && seen.mail.length === 1, `${r.code} ${r.first} ${seen.mail.length}`);
    check("... et le verdict ne repete jamais ce que le fournisseur a repondu", !r.first.includes("CONSIGNE"));
    dbDown = false;
    seen.db.length = 0;
    seen.mail.length = 0;
    r = await play({ alert, jobs: [{ ...backup, targets: [{ name: "mon-app", projectId: "projet-de-recette", provider: "un-autre" }] }] }, backup.name, { BREVO_API_KEY: MAILKEY, NEON_API_KEY: DBKEY });
    check("une base dont aucun module livre ne sait faire la copie : rien n'est demande, le passage sort a 40, le dit, et l'email part", r.code === 40 && r.first === "hv sauvegardes failed and mailed: 1 backup(s) could not be started" && seen.db.length === 0 && seen.mail.length === 1, `${r.code} ${r.first}`);

    // The watch: what a database module reads of its own consumption.
    const watch = { kind: "quota", name: "veille", cron, config: { dbThresholdPct: 60 } };
    seen.mail.length = 0;
    r = await play({ alert, jobs: [watch] }, watch.name, { BREVO_API_KEY: MAILKEY });
    check("une veille sans rien a lire (aucune cle de module) : le passage sort a 0", r.code === 0 && r.first === "hv veille ok" && seen.db.length === 0, `${r.code} ${r.first}`);
    dbDown = true;
    r = await play({ alert, jobs: [watch] }, watch.name, { BREVO_API_KEY: MAILKEY, NEON_API_KEY: DBKEY });
    check("une veille qui n'a pas pu lire chez le fournisseur : l'email le dit, et le passage sort a 40, le code d'un echec dont l'email est parti", r.code === 40 && r.first === "hv veille failed and mailed: 1 check(s) could not read" && seen.db.length >= 1 && seen.mail.length === 1, `${r.code} ${r.first} ${seen.mail.length} | ${r.err.slice(-300)}`);
    dbDown = false;
    seen.db.length = 0;
    seen.mail.length = 0;

    const zoned = { ...ping, timezone: "Europe/Paris", cron: (() => {
      const p = worker.inZone(now, "Europe/Paris");
      return `${p.getUTCMinutes()} ${p.getUTCHours()} * * *`;
    })() };
    siteStatus = 503;
    seen.mail.length = 0;
    r = await play({ alert, jobs: [zoned] }, zoned.name, { CRON_SECRET_MON_APP: SECRET, BREVO_API_KEY: MAILKEY });
    check("un horaire ecrit a l'heure de Paris : l'echec alerte, et l'email dit le fuseau de l'horaire", r.code === 40 && seen.mail.length === 1 && /Europe\/Paris/.test(seen.mail[0].body?.htmlContent ?? ""), `${r.code} ${seen.mail.length}`);
    siteStatus = 200;

    // The journal, for real: a run that lasts, a job that leaves by itself, a crash outside the job.
    // Both outputs are read as they come: what a provider keeps of a run is their mix.
    const entry = (name, lines) => {
      writeFileSync(join(dir, name), [...lines, ""].join("\n"), "utf8");
      return new Promise((ok) => {
        const child = spawn(process.execPath, [join(dir, name)], { env: { ...process.env } });
        let all = "";
        child.stdout.on("data", (c) => (all += c));
        child.stderr.on("data", (c) => (all += c));
        child.on("close", (code) => ok({ code, all: all.replace(/\r\n/g, "\n") }));
      });
    };
    r = await entry("lent.mjs", [
      'import { exitCodeOf, journal, verdict } from "./run.mjs";',
      'const kept = journal("lent", { holdMs: 150 });',
      'console.log("avant le delai");',
      "await new Promise((ok) => setTimeout(ok, 700));",
      'console.error("apres le delai");',
      "await new Promise((ok) => setTimeout(ok, 200));",
      'const outcome = { ok: false, cause: "trop long", told: true };',
      'kept.release(verdict("lent", outcome));',
      "process.exitCode = exitCodeOf(outcome);",
    ]);
    check("un passage qui dure plus que le delai, pour de vrai : son journal sort sans attendre son verdict, sous une premiere ligne qui est la sienne ; le verdict vient en dernier, et le code de sortie dit toujours comment il a fini", r.code === 40 && /^hv lent still running after \d+ s: its journal follows, its verdict comes last\navant le delai\n/.test(r.all) && r.all.trimEnd().endsWith("apres le delai\nhv lent failed and mailed: trop long"), `${r.code} ${JSON.stringify(r.all.slice(0, 300))}`);
    r = await entry("part.mjs", ['import { journal } from "./run.mjs";', 'journal("presse");', 'console.log("une ligne du job");', "process.exit(3);"]);
    check("un job qui quitte de lui-meme avant le verdict : ce qui etait retenu est ecrit en partant, sous une premiere ligne qui dit qu'aucun verdict n'est venu, et le code de sortie est le sien (jamais 0, jamais 40)", r.code === 3 && r.all === "hv presse ended before saying how it went: what it printed follows\nune ligne du job\n", `${r.code} ${JSON.stringify(r.all.slice(0, 300))}`);
    r = await entry("plante.mjs", ['import { journal } from "./run.mjs";', 'journal("plante");', 'console.log("avant le plantage");', 'setTimeout(() => { throw new Error("boum hors du job"); }, 20);', "await new Promise((ok) => setTimeout(ok, 3000));"]);
    check("un plantage hors du job : Node sort en erreur de lui-meme (jamais 40), et le journal retenu est ecrit malgre tout, sans verdict", r.code === 1 && /boum hors du job/.test(r.all) && r.all.includes("hv plante ended before saying how it went: what it printed follows\navant le plantage\n") && !/^hv plante (ok|failed)/m.test(r.all), `${r.code} ${JSON.stringify(r.all.slice(0, 300))}`);
    r = await entry("partout.mjs", [
      "const log = console.log;",
      'import { journal } from "./run.mjs";',
      'const kept = journal("partout");',
      'log("par une methode de console gardee avant le journal");',
      'process.stdout.write("par une ecriture directe sur la sortie standard\\n");',
      'process.emitWarning("un avertissement de Node");',
      "await new Promise((ok) => setTimeout(ok, 100));",
      'kept.release("hv partout ok");',
    ]);
    check("tout ce qui ecrit pendant le passage est retenu, pour de vrai : une methode de console gardee avant le journal, une ecriture directe, un avertissement de Node ; le verdict reste la premiere ligne", r.code === 0 && r.all.startsWith("hv partout ok\npar une methode de console gardee avant le journal\npar une ecriture directe sur la sortie standard\n") && /Warning: un avertissement de Node/.test(r.all), `${r.code} ${JSON.stringify(r.all.slice(0, 300))}`);
    r = await entry("muet.mjs", ['import { journal } from "./run.mjs";', 'journal("muet");', 'console.log("avant de se taire");', "await new Promise(() => {});"]);
    check("un passage qui s'arrete sans avoir fini : une erreur (jamais 0, jamais 40), et son journal est ecrit", r.code !== 0 && r.code !== 40 && r.all.includes("hv muet ended before saying how it went: what it printed follows\navant de se taire\n"), `${r.code} ${JSON.stringify(r.all.slice(0, 300))}`);
  } finally {
    server.closeAllConnections?.();
    await new Promise((ok) => server.close(() => ok()));
  }
}

for (const d of dirs) rmSync(d, { recursive: true, force: true });
console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) process.exit(1);
