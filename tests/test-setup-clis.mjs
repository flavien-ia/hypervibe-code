#!/usr/bin/env node
// test-setup-clis.mjs - The installers of /start-hypervibe-code (scripts/setup-clis-windows.ps1 and
// setup-clis-mac.sh, lot 7, step 7b): the forge's command line comes from its module, through the
// forge's facade (forge.mjs tool), never one tool written in them. For a project whose forge is
// each module shipped:
//   - Windows: the batch file the installer writes at blank (-DryRun, nothing launched) installs
//     that module's tool by its declared command, puts its declared folder in the PATH, signs in
//     by its declared command with its choices, reports it by its name, and names no other forge;
//   - macOS: the script the installer writes at blank (--dry-run, nothing launched) asks the
//     facade of THIS harness, and bash reads it without an error.
// Nothing is installed, nothing is signed in. Windows' part runs on Windows only; the macOS
// script is read wherever bash is found.
//
//   node tests/test-setup-clis.mjs
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
import { startSkillDir, startText } from "./_start-texts.mjs";
const WORK = mkdtempSync(join(tmpdir(), "hv-setup-clis-"));
const WINDOWS = join(SCRIPTS, "setup-clis-windows.ps1");
const MAC = join(SCRIPTS, "setup-clis-mac.sh").replaceAll(String.fromCharCode(92), "/");
// The installers speak the harness's language (R7, revue finale 7.21: the solo's Windows file spoke
// French in an English harness, and /start-hypervibe-code quoted its French ending for macOS too).
const HARNESS = JSON.parse(readFileSync(join(SCRIPTS, "..", ".claude-plugin", "plugin.json"), "utf8")).name.replace(/^hypervibe-code$/, "hypervibe");
const SAYS =
  HARNESS === "hypervibe"
    ? { missing: "[MISSING]", noHostTool: "The host of the site needs no command line on this machine", noClockTool: "The shared clock needs no command line on this machine", clockIsForge: "It is the command line of the forge", choose: "choose: ", signIn: "Sign-in", noForgeTool: "The forge needs no command line on this machine: nothing is installed for it.", forgeReady: "[OK] The forge ready", forgeLabel: "The forge", byHand: /To install by hand/ }
    : { missing: "[MANQUE]", noHostTool: "Aucun outil a installer", noClockTool: "Aucun outil a installer sur cette machine pour l'horloge", clockIsForge: "Son outil est celui de la forge", choose: "Choisis : ", signIn: "Connexion", noForgeTool: "Aucun outil a installer pour la forge sur cette machine.", forgeReady: "[OK] La forge est prete", forgeLabel: "La forge", byHand: /A installer a la main|Pas d.installation automatique/ };

let checks = 0;
let failures = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${ok || !detail ? "" : ` : ${String(detail).slice(0, 400)}`}`);
}

/** The forge modules this harness ships, each with the command line it declares. */
const providersDir = join(SCRIPTS, "forge", "providers");
const modules = [];
// The forges with no command line (step F1, 07/11/2026): no tool to name nor to install; the
// installers say so, install nothing, and count the forge ready only once its facade says it
// answers to the key filed (step F3).
const toolless = [];
for (const p of readdirSync(providersDir).filter((x) => existsSync(join(providersDir, x, "index.mjs")))) {
  const mod = await import(pathToFileURL(join(providersDir, p, "index.mjs")).href);
  if (!mod.requirements().clis[0]) toolless.push({ provider: p, displayName: mod.meta.displayName });
  else modules.push({ provider: p, displayName: mod.meta.displayName, cli: mod.requirements().clis[0] });
}
/** The forge's section of a file the installer wrote, up to the next step. */
const forgeSection = (text) => {
  const from = text.indexOf("=== [1/");
  const to = text.indexOf("=== [2/", from + 1);
  return from < 0 ? "" : text.slice(from, to < 0 ? undefined : to);
};
const words = (m) => [m.cli.name, m.cli.label, m.displayName].filter(Boolean);
// The site host's command line, from its module (lot 8, step 7a): the installers name none.
const hostsDir = join(SCRIPTS, "host", "providers");
const hostModules = [];
for (const p of readdirSync(hostsDir).filter((x) => existsSync(join(hostsDir, x, "index.mjs")))) {
  const mod = await import(pathToFileURL(join(hostsDir, p, "index.mjs")).href);
  hostModules.push({ provider: p, displayName: mod.meta.displayName, cli: mod.requirements().clis?.[0] ?? null });
}
const hostWords = (m) => [m.cli?.name, m.cli?.label, m.displayName].filter(Boolean);
const has = (text, word) => new RegExp(`(^|[^A-Za-z0-9_-])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z0-9_-]|$)`, "m").test(text);

/** A project folder whose stack manifest chooses that forge. */
function projectFor(provider) {
  const dir = join(WORK, `projet-${provider}`);
  mkdirSync(join(dir, ".hypervibe"), { recursive: true });
  writeFileSync(join(dir, ".hypervibe", "stack.json"), JSON.stringify({ forge: provider }));
  return dir;
}

try {
  console.log("── Les installeurs ne nomment aucun outil de forge ──");
  for (const file of [WINDOWS, MAC]) {
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    const named = modules.flatMap((m) => words(m).filter((w) => has(text, w)).map((w) => `${m.provider}:${w}`));
    check(`${file.split(/[\\/]/).pop()} : présent, et l'outil de la forge lui vient de la façade (forge.mjs tool), jamais nommé`, text.length > 0 && /forge[\\/]forge\.mjs/.test(text) && /\btool --os (win32|darwin)\b/.test(text) && named.length === 0, named.join(", "));
  }

  for (const helper of ["_ensure-tools-path.mjs", "_ensure-tools-path.sh"]) {
    const text = readFileSync(join(SCRIPTS, helper), "utf8");
    const named = modules.flatMap((m) => [...words(m), ...Object.values(m.cli.installs ?? {}).map((w) => w?.dir).filter(Boolean).map((d) => d.split(/[\\/]/).pop())].filter((w) => has(text, w)).map((w) => `${m.provider}:${w}`));
    check(`${helper} : aucun outil de forge, ni le dossier d'aucun (chaque module trouve le sien)`, named.length === 0, named.join(", "));
  }

  console.log("\n── Les installeurs ne nomment aucun outil d'hébergeur (7a) ──");
  for (const file of [WINDOWS, MAC]) {
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    const named = hostModules.flatMap((m) => hostWords(m).filter((w) => has(text, w)).map((w) => `${m.provider}:${w}`));
    check(`${file.split(/[\\/]/).pop()} : aucun outil d'hébergeur nommé, l'hébergeur lu dans sa façade quand il en faut un`, named.length === 0, named.join(", "));
  }

  console.log("\n── Windows : l'outil de l'hébergeur lu dans son module, hébergeur par hébergeur (7a) ──");
  const winText = existsSync(WINDOWS) ? readFileSync(WINDOWS, "utf8") : "";
  if (process.platform !== "win32" || !/host[\\/]host\.mjs/.test(winText)) {
    check("(cet installeur n'installe aucun outil d'hébergeur, ou ce n'est pas Windows)", true);
  } else {
    for (const m of hostModules) {
      const dir = join(WORK, `hote-${m.provider}`);
      mkdirSync(join(dir, ".hypervibe"), { recursive: true });
      writeFileSync(join(dir, ".hypervibe", "stack.json"), JSON.stringify({ host: m.provider }));
      const r = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", WINDOWS, "-DryRun"], { cwd: dir, encoding: "utf8", windowsHide: true, timeout: 120000, env: { ...process.env, TEMP: WORK, TMP: WORK } });
      const path = String(r.stdout ?? "").trim().split(/\r?\n/).at(-1) ?? "";
      const bat = existsSync(path) ? readFileSync(path, "latin1") : "";
      if (m.cli) {
        check(`${m.provider} : son outil installé par la commande qu'il déclare, sa connexion par la sienne`, bat.includes(`where ${m.cli.name} >nul 2>&1`) && bat.includes(`call ${m.cli.installs.win32.command}`) && bat.includes(`call ${m.cli.login} >nul 2>&1`) && bat.includes(`call ${m.cli.signIn.command}`), path);
        check(`${m.provider} : ... et le rapport final le nomme`, bat.includes(`echo   [OK] ${m.cli.label})`) && !bat.includes("__HOST_"));
      } else {
        check(`${m.provider} : aucun outil à installer, dit, et l'hébergeur compté prêt`, bat.includes(SAYS.noHostTool) && bat.includes('set "STATUS_HOST=OK"') && !bat.includes("__HOST_"), path);
      }
    }
  }

  console.log("\n── Windows : le fichier écrit à blanc, forge par forge ──");
  if (process.platform !== "win32") {
    check("(pas sous Windows : l'installeur Windows n'est pas joué ici)", true);
  } else {
    for (const m of modules) {
      const r = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", WINDOWS, "-DryRun"], { cwd: projectFor(m.provider), encoding: "utf8", windowsHide: true, timeout: 120000, env: { ...process.env, TEMP: WORK, TMP: WORK } });
      const path = String(r.stdout ?? "").trim().split(/\r?\n/).at(-1) ?? "";
      const bat = existsSync(path) ? readFileSync(path, "latin1") : "";
      const win = m.cli.installs.win32;
      const pathLine = bat.split(/\r?\n/).find((l) => l.startsWith("SET PATH=")) ?? "";
      check(`${m.provider} : rien n'est lancé, le fichier est écrit là où l'installeur le dit, dans le dossier temporaire`, r.status === 0 && path.toLowerCase().startsWith(WORK.toLowerCase()) && bat.length > 0, `${r.status} ${path} ${String(r.stderr ?? "").slice(0, 200)}`);
      check(`${m.provider} : l'outil de son module, installé par la commande qu'il déclare`, bat.includes(`where ${m.cli.name} >nul 2>&1`) && bat.includes(`call ${win.command}`), pathLine);
      check(`${m.provider} : ... son dossier dans le PATH du fichier`, pathLine.includes(`${win.dir};`), pathLine);
      check(`${m.provider} : ... sa connexion, avec ce qu'on y choisit, vérifiée par sa commande`, bat.includes(`call ${m.cli.signIn.command}`) && bat.includes(`${SAYS.choose}${m.cli.signIn.choices.join(", ")}`) && bat.includes(`call ${m.cli.login} >nul 2>&1`));
      check(`${m.provider} : ... et le rapport final le nomme`, bat.includes(`echo   [OK] ${m.cli.label})`) && bat.includes(`${SAYS.missing} ${m.cli.label} -`) && !bat.includes("__FORGE_"));
      const others = modules.filter((o) => o !== m).flatMap((o) => words(o).filter((w) => has(bat, w)));
      check(`${m.provider} : ... et aucune autre forge n'y est nommée`, others.length === 0, others.join(", "));
    }
    // Step F3: a forge with no command line. Nothing installed, said; ready only once its facade
    // says it answers to the key filed (forge.mjs status), never because nothing was to do.
    for (const m of toolless) {
      const r = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", WINDOWS, "-DryRun"], { cwd: projectFor(m.provider), encoding: "utf8", windowsHide: true, timeout: 120000, env: { ...process.env, TEMP: WORK, TMP: WORK } });
      const path = String(r.stdout ?? "").trim().split(/\r?\n/).at(-1) ?? "";
      const bat = existsSync(path) ? readFileSync(path, "latin1") : "";
      const part = forgeSection(bat);
      const lines = part.split(/\r?\n/);
      const asked = lines.findIndex((l) => /forge[\\/]forge\.mjs" status 2>nul \| findstr \/r \/c:"signedIn\.:true" >nul$/.test(l));
      const gate = lines.findIndex((l, i) => i > asked && l === "if errorlevel 1 goto forge_not_ready");
      const ready = lines.findIndex((l) => l === 'set "STATUS_FORGE=OK"');
      check(`${m.provider} (aucune ligne de commande) : rien n'est lancé, le fichier est écrit, et il le dit sans rien installer ni envoyer à une page`, r.status === 0 && part.includes(SAYS.noForgeTool) && !SAYS.byHand.test(part) && !/^(?:where|call) /m.test(part) && !bat.includes("__FORGE_"), `${r.status} ${path}`);
      check(`${m.provider} : ... la forge comptée prête seulement quand sa façade dit qu'elle répond à la clé rangée`, asked >= 0 && gate === asked + 1 && ready === gate + 1 && lines.filter((l) => l === 'set "STATUS_FORGE=OK"').length === 1, lines.slice(Math.max(0, asked), asked + 3).join(" / "));
      check(`${m.provider} : ... et le rapport final la nomme sans nommer aucune forge`, bat.includes(`${SAYS.missing} ${SAYS.forgeLabel} -`) && modules.flatMap((o) => words(o).filter((w) => has(bat, w))).length === 0 && !has(bat, m.displayName), part.slice(0, 200));
    }
  }

  console.log("\n── macOS : le script écrit à blanc, lu par bash ──");
  const bash = spawnSync("bash", ["--version"], { encoding: "utf8", windowsHide: true });
  if (bash.status !== 0) {
    check("(bash introuvable ici : le script macOS n'est pas lu)", true);
  } else {
    const r = spawnSync("bash", [MAC, "--dry-run"], { cwd: projectFor(modules[0].provider), encoding: "utf8", windowsHide: true, timeout: 60000 });
    const script = String(r.stdout ?? "");
    const file = join(WORK, "script-mac.sh");
    writeFileSync(file, script);
    const syntax = spawnSync("bash", ["-n", file], { encoding: "utf8", windowsHide: true });
    check("rien n'est lancé, le script est écrit et rendu, et bash le lit sans erreur", r.status === 0 && script.startsWith("#!/bin/bash") && syntax.status === 0, `${r.status} ${String(syntax.stderr ?? "").slice(0, 300)}`);
    check("... et l'outil de l'horloge, il le demande à la façade de l'horloge de CE harnais (8f)", /CLOCK_JS="[^"]*\/scripts\/clock\/clock\.mjs"/.test(script) && !script.includes("__CLOCK_JS__"));
    check("... il demande l'outil à la façade de CE harnais, pour macOS", /FORGE_JS="[^"]*\/scripts\/forge\/forge\.mjs"/.test(script) && /tool --os darwin --field/.test(script) && !script.includes("__FORGE_JS__"));
    const named = modules.flatMap((m) => words(m).filter((w) => has(script, w)));
    check("... sans nommer aucun outil de forge", named.length === 0, named.join(", "));
    // Step F3: a forge that names no command line (code 6) is said, nothing installed, and counted
    // ready only under its facade's answer (forge.mjs status).
    const branch = script.slice(script.indexOf('if [ "$FORGE_RC" = "6" ]; then'), script.indexOf('elif [ -z "$FORGE_NAME" ]; then'));
    const blines = branch.split("\n").map((l) => l.trim());
    const gateAt = blines.indexOf('if node "$FORGE_JS" status 2>/dev/null | grep -q "signedIn.:true"; then');
    check("... une forge sans ligne de commande (code 6) : dite, rien d'installé, comptée prête seulement quand sa façade dit qu'elle répond (F3)", /FORGE_NAME="\$\(forge_field name\)"\nFORGE_RC=\$\?/.test(script) && branch.length > 0 && branch.includes(SAYS.noForgeTool) && gateAt > 0 && blines[gateAt + 1] === "STATUS_FORGE=OK" && blines.filter((l) => l === "STATUS_FORGE=OK").length === 1 && !/command -v|\$FORGE_INSTALL|\$FORGE_SIGNIN/.test(branch), branch.slice(0, 300));
    if (toolless.length) {
      const r6 = spawnSync("bash", [MAC, "--dry-run"], { cwd: projectFor(toolless[0].provider), encoding: "utf8", windowsHide: true, timeout: 60000 });
      const out6 = String(r6.stdout ?? "");
      const named6 = toolless.filter((m) => has(out6, m.displayName)).map((m) => m.displayName);
      check("... et le script écrit pour un projet dont la forge n'en a pas ne nomme aucune forge", r6.status === 0 && out6.startsWith("#!/bin/bash") && named6.length === 0, `code ${r6.status}, début ${JSON.stringify(out6.slice(0, 40))}, forges nommées [${named6.join(", ")}], ${String(r6.stderr ?? "").slice(0, 200)}`);
    }
    // Run twice above: macOS's mktemp replaces only TRAILING Xs, so a suffix after them gives one
    // fixed name, refused the second time (3.5.0 beta, macOS). Read in the file, on every system.
    const temps = [...readFileSync(MAC, "utf8").matchAll(/\$\(mktemp\s+(?:-\S+\s+)*"?([^\s")]+)/g)].map((m) => m[1]);
    check("... et son fichier temporaire a un nom neuf à chaque lancement, sous macOS aussi (les X finissent le modèle de mktemp)", temps.length > 0 && temps.every((t) => /X{6,}$/.test(t)), temps.join(", "));
    // The host's tool (7a): asked on macOS when it is on Windows, and only then. The template holds
    // the facade's path as a mark filled in at writing time: a mark left unfilled is caught too.
    const macText = readFileSync(MAC, "utf8");
    const macAsks = /host\/host\.mjs|__HOST_JS__/.test(macText);
    check("... l'outil de l'hébergeur demandé sur macOS quand il l'est sur Windows, et seulement alors (7a)", macAsks === /host[\\/]host\.mjs/.test(winText));
    if (macAsks) check("... et l'outil de l'hébergeur, il le demande à la façade de l'hébergement (7a)", /HOST_JS="[^"]*\/scripts\/host\/host\.mjs"/.test(script) && /host_field\(\) \{ node "\$HOST_JS" tool --os darwin --field/.test(script) && !script.includes("__HOST_JS__"));
  }
  // Lot 8, step 8f (6c before it): the shared clock's tool comes from its module, through the clock's
  // facade (clock.mjs tool), never one tool written in the installers; one that declares no sign-in is
  // checked installed, never signed in, and no installer reads a key from the environment.
  const both = [WINDOWS, MAC].map((f) => (existsSync(f) ? readFileSync(f, "utf8") : "")).join("\n");
  const clocksDir = join(SCRIPTS, "clock", "providers");
  const clockModules = [];
  for (const p of readdirSync(clocksDir).filter((x) => existsSync(join(clocksDir, x, "index.mjs")))) {
    const mod = await import(pathToFileURL(join(clocksDir, p, "index.mjs")).href);
    clockModules.push({ provider: p, displayName: mod.meta.displayName, cli: mod.requirements().clis?.[0] ?? null });
  }
  const clockNamed = clockModules.filter((m) => m.cli && !modules.some((f) => f.cli.name === m.cli.name)).flatMap((m) => [m.cli.name, m.cli.label].filter((w) => has(both, w)).map((w) => `${m.provider}:${w}`));
  // The clock whose tool is installed is the machine's (--machine, final review 4.4): the installer
  // runs from /start-hypervibe-code's folder, and a project there that chose its own clock must not decide it.
  check("the installers take the clock's tool from the clock's facade (clock.mjs tool), the machine's clock and not a folder's project's, name none, and read no key from the environment (8f, 4.4)", both.length > 0 && /clock[\\/]clock\.mjs" tool --os win32 --machine/.test(both) && /clock_field\(\) \{ node "\$CLOCK_JS" tool --os darwin --machine --field/.test(both) && clockNamed.length === 0 && !/CLOUDFLARE_API_TOKEN|whoami/.test(both), clockNamed.join(", "));
  if (process.platform === "win32") {
    for (const m of clockModules) {
      // The machine's manifest names the clock; the folder's project names one no harness ships,
      // which would leave the clock unread if the installer looked there.
      const dir = join(WORK, `horloge-${m.provider}`);
      const home = join(WORK, `poste-${m.provider}`);
      mkdirSync(join(dir, ".hypervibe"), { recursive: true });
      mkdirSync(join(home, ".hypervibe"), { recursive: true });
      writeFileSync(join(dir, ".hypervibe", "stack.json"), JSON.stringify({ clock: "un-autre" }));
      writeFileSync(join(home, ".hypervibe", "stack.json"), JSON.stringify({ clock: m.provider }));
      const r = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", WINDOWS, "-DryRun"], { cwd: dir, encoding: "utf8", windowsHide: true, timeout: 120000, env: { ...process.env, TEMP: WORK, TMP: WORK, HYPERVIBE_STACK_HOME: home } });
      const path = String(r.stdout ?? "").trim().split(/\r?\n/).at(-1) ?? "";
      const bat = existsSync(path) ? readFileSync(path, "latin1") : "";
      const forgeTool = modules.some((f) => m.cli && f.cli.name === m.cli.name);
      if (!m.cli) {
        check(`clock ${m.provider} : aucun outil a installer, dit, et l'horloge comptee prete`, bat.includes(SAYS.noClockTool) && bat.includes('set "STATUS_CLOCK=OK"') && !bat.includes("__CLOCK_"), path);
      } else if (forgeTool) {
        check(`clock ${m.provider} : son outil est celui de la forge, deja installe, jamais deux fois`, bat.includes(SAYS.clockIsForge) && bat.includes('set "STATUS_CLOCK=%STATUS_FORGE%"') && !bat.includes("__CLOCK_"), path);
      } else {
        check(`clock ${m.provider} : son outil installe par la commande qu'il declare, verifie par la sienne, et le rapport le nomme`, bat.includes(`where ${m.cli.name} >nul 2>&1`) && bat.includes(`call ${m.cli.installs.win32.command}`) && bat.includes(`call ${m.cli.version} >nul 2>&1`) && bat.includes(`echo   [OK] ${m.cli.label})`) && !bat.includes("__CLOCK_"), path);
        check(`clock ${m.provider} : ... et, ne declarant aucune connexion, il n'est jamais connecte`, m.cli.login !== null || !new RegExp(`goto clock_ok\\r?\\necho\\.\\r?\\necho ${SAYS.signIn}`).test(bat), path);
      }
    }
  }

  console.log("\n── Ce que l'installeur dit à la personne, dans la langue du harnais (revue finale 7.21) ──");
  {
    const win = existsSync(WINDOWS) ? readFileSync(WINDOWS, "utf8") : "";
    const mac = existsSync(MAC) ? readFileSync(MAC, "utf8") : "";
    // The installer is launched by /start-hypervibe-code itself, or by the stack's sheet it follows (`#tools`): an
    // administrator's /start-hypervibe-code launches its own (Step 5) and follows that sheet for the account keys only,
    // so its sentences are read where the installer is launched (lot 1 of the Enterprise harnesses).
    const skillText = readFileSync(join(startSkillDir(join(SCRIPTS, "..")), "SKILL.md"), "utf8");
    const start = skillText.includes("scripts/stack/START.md#tools") ? startText(join(SCRIPTS, "..")) : skillText;
    const told = start.split("\n").filter((l) => /^> (?:A window just opened|A terminal window just opened|Une fenêtre vient de s'ouvrir|Un terminal vient de s'ouvrir)/.test(l));
    const quoted = told.flatMap((l) => [...l.matchAll(/"([^"]*Claude[^"]*)"/g)].map((m) => m[1]));
    check("/start-hypervibe-code cite la phrase de fin que chaque installeur affiche, sous Windows comme sous macOS (revue finale 7.21)", told.length === 2 && quoted.length >= 2 && quoted.every((q) => win.includes(`echo ${q}`) && mac.includes(`echo "${q}"`)), quoted.join(" | "));
    if (HARNESS === "hypervibe") {
      const french = /Reviens|Rapport final|\[MANQUE\]|Aucun outil|Choisis|Connexion|pret\.|installe\.|Horloge partagee|Hebergeur|Outil de |cle du coffre/.exec(win);
      check("l'installeur Windows du solo parle anglais, comme celui de macOS (revue finale 7.21)", !french, french?.[0]);
    }
    const steps = [...win.matchAll(/echo === \[(\d)\/(\d)\]/g)].map((m) => [Number(m[1]), Number(m[2])]);
    const total = steps[0]?.[1];
    const numbers = [...new Set(steps.map(([n]) => n))].sort((a, b) => a - b);
    check("l'installeur Windows numérote ses étapes de 1 au nombre qu'il annonce, sans trou (revue finale 7.21)", steps.length > 0 && steps.every(([, t]) => t === total) && numbers.length === total && numbers.every((n, i) => n === i + 1), steps.map(([n, t]) => `${n}/${t}`).join(" "));
  }
} finally {
  rmSync(WORK, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}

console.log(`\n${checks - failures}/${checks} vérifications`);
if (failures) process.exit(1);
