#!/usr/bin/env node
// test-skills-guard.mjs - No skill tells Claude to run a command its own guard refuses (lot 7
// inventory, 06/10/2026): three administrator skills ended on `git -C "$WORKDIR" add -A`, refused
// by the sweeping-stage rule, so their changes never reached the project as written. Every bash
// block of every skill goes through the guard's decide(); an ASK is fine (a human confirms), a
// DENY is a skill that cannot finish. Since lot 8 (step 7b), every gesture a facade's contract says
// changes something (FACADE_GESTURES), as a block writes it, must ASK. Reads the harness's own
// files: nothing runs.
//
//   node tests/test-skills-guard.mjs

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { decide } = await import(pathToFileURL(join(ROOT, "hooks", "rules.mjs")).href);

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${detail})` : ""}`);
}

function* skillFiles(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* skillFiles(p);
    else if (/^SKILL.*\.md$/.test(name)) yield p;
  }
}

// A fenced bash block, quoted in a callout ("> ") or not. The prefix never spans a line: a
// pattern that let it swallow the blank line before a fence missed four blocks out of ten.
const BLOCK = /^([ \t]*>?[ \t]*)```(?:bash|sh|shell)[ \t]*\n([\s\S]*?)^\1```/gm;
const FENCE = /^[ \t]*>?[ \t]*```(?:bash|sh|shell)[ \t]*$/gm;

// Lot 8, step 7b: a gesture a facade's contract says changes something (FACADE_GESTURES) asks, as
// each skill writes it. Each line of a block that launches a facade (its path, or a variable the
// block sets to it) is replayed with the assignments written before it in the block: a verb the
// contract ranges in `asks` (and, for a verb that also reads, the words that make it a change) must
// ask. A block that launches a facade through its usual variable ($DNS, $REGISTRAR, $EMAIL) set in
// an earlier block is replayed with that variable set as the skills set it: each command runs in a
// shell of its own, so the command Claude runs sets it again.
const FACADES = {};
for (const capability of ["dns", "registrar", "email"]) {
  const { FACADE_GESTURES } = await import(pathToFileURL(join(ROOT, "scripts", capability, "contract.mjs")).href);
  FACADES[FACADE_GESTURES.facade] = { ...FACADE_GESTURES, capability };
}
// R7: the facades the guardrail classes itself (GUARDED_FACADES in hooks/rules.mjs: the database, the
// site, the storage, the AI keys, the clock, the forge) join them. For these, a verb
// asks when every example of it asks (`destroy`, `suspend`, `merge`, `revoquer`...); a verb that asks
// or passes depending on its words (`deploy`, `vars`, `domain`, `always-on`, `restore-backup`,
// `restore-export`, a verb with a dry run) is replayed on its examples by test-guard-coverage.mjs and
// tests/test-hooks.mjs instead.
const { GUARDED_FACADES } = await import(pathToFileURL(join(ROOT, "hooks", "rules.mjs")).href);
for (const [capability, gestures] of Object.entries(GUARDED_FACADES)) FACADES[gestures.facade] = { ...gestures, capability, guarded: true };
/** Whether a facade's verb and the words after it make a gesture its contract (or the guardrail's
 *  own classing) asks before. */
function changes(gestures, words) {
  const asks = gestures.asks.filter((g) => g.split(" ")[0] === words[0]);
  if (!asks.length) return false;
  const passes = gestures.passes.filter((g) => g.split(" ")[0] === words[0]);
  if (!passes.length) return true;
  if (gestures.guarded) return false;
  const free = new Set(passes.flatMap((g) => g.split(" ").filter((w) => w.startsWith("--"))));
  return asks.flatMap((g) => g.split(" ").filter((w) => w.startsWith("--") && !free.has(w))).some((f) => words.includes(f));
}
const unquote = (w) => w.replace(/^(["'])(.*)\1$/, "$2");
/** The lines of a bash block that launch a gesture a facade's contract asks before, each with the
 *  assignments written before it in the block (where the guardrail reads the variable from). */
function facadeGestures(body) {
  const assigned = new Map();
  const before = [];
  const out = [];
  for (const line of body.replace(/\\\n/g, " ").split("\n")) {
    const set = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (set) {
      assigned.set(set[1], unquote(set[2].trim()));
      before.push(line);
      continue;
    }
    const words = line.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
    const at = words.indexOf("node");
    if (at < 0 || at + 1 >= words.length) continue;
    let path = unquote(words[at + 1]);
    let usual = null;
    const variable = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(path);
    if (variable) {
      path = assigned.get(variable[1]) ?? "";
      if (!path) {
        const by = Object.values(FACADES).find((f) => f.facade.replace(/\.mjs$/, "").toUpperCase() === variable[1]);
        if (by) {
          path = `$PLUGIN_DIR/scripts/${by.capability}/${by.facade}`;
          usual = `${variable[1]}="${path}"`;
        }
      }
    }
    const facade = FACADES[path.split(/[\\/]/).pop()];
    if (!facade || !changes(facade, words.slice(at + 2).map(unquote))) continue;
    const command = line.replace(/\s<<-?\s*(["']?)\w+\1/, "");
    out.push({ line: line.trim(), usual: Boolean(usual), text: [...(usual ? [usual] : []), ...before, command].join("\n") });
  }
  return out;
}
/** The gestures among `found` the guardrail lets by. */
const letBy = (found, ask = decide) => found.filter((g) => ask(g.text)?.decision !== "ask");

let fences = 0;
let blocks = 0;
const refused = [];
let gestures = 0;
let usual = 0;
const escaped = [];
for (const file of skillFiles(join(ROOT, "skills"))) {
  const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  fences += (text.match(FENCE) ?? []).length;
  for (const m of text.matchAll(BLOCK)) {
    blocks += 1;
    const prefix = m[1];
    const body = prefix.includes(">") ? m[2].replace(/^[ \t]*>[ \t]?/gm, "") : m[2];
    const verdict = decide(body);
    if (verdict?.decision === "deny") {
      refused.push(`${relative(ROOT, file)}:${text.slice(0, m.index).split("\n").length}`);
    }
    const found = facadeGestures(body);
    gestures += found.length;
    usual += found.filter((g) => g.usual).length;
    for (const g of letBy(found)) escaped.push(`${relative(ROOT, file)}:${text.slice(0, m.index).split("\n").length} ${g.line}`);
  }
}

console.log("── Ce que les skills font lancer, face au garde-fou ──");
check(`chaque bloc est lu (${blocks} sur ${fences})`, blocks === fences && blocks > 0);
check("aucun n'est refusé", refused.length === 0, refused.join(", "));

console.log("\n── Les gestes de façade qui changent quelque chose demandent, tels que les skills les écrivent (lot 8, 7b) ──");
check(gestures ? `chacun des ${gestures} gestes demande, rejoué avec les affectations de son bloc${usual ? ` (dont ${usual} par la variable habituelle de sa façade, posée par un bloc précédent)` : ""}` : "aucune skill de ce harnais n'écrit de geste de façade qui change quelque chose", escaped.length === 0, escaped.join(" | "));

console.log("\n── Témoins ──");
check("une indexation en vrac est bien vue comme refusée", decide('git -C "$WORKDIR" add -A')?.decision === "deny");
check("la même, préfixée d'une dispense tapée dans la commande, reste refusée (3.5.0)", decide('HYPERVIBE_GUARD_ALLOW_SWEEP=1 git -C "$WORKDIR" add -A')?.decision === "deny");
{
  const set = facadeGestures('DNS="$PLUGIN_DIR/scripts/dns/dns.mjs"\nnode "$DNS" put example.fr --replace --purpose site <<\'RECORDS\'\n[]\nRECORDS\nnode "$DNS" put example.fr --purpose site\nnode "$DNS" records example.fr');
  check("un geste de façade posé par une variable du bloc est trouvé, et demande ; une écriture qui ne remplace pas et une lecture n'en sont pas", set.length === 1 && letBy(set).length === 0);
  const usualOne = facadeGestures('node "$EMAIL" relax --provider brevo --by "moi"\nnode "$EMAIL" relaxation');
  check("un geste lancé par la variable habituelle d'une façade, posée plus haut, est rejoué avec elle, et demande", usualOne.length === 1 && usualOne[0].usual && letBy(usualOne).length === 0);
  check("un geste que le garde-fou laisserait passer serait dit", letBy(set, () => null).length === 1);
  check("chaque contrat de façade est lu (zone, registraire, envoi), et chaque façade que le garde-fou classe lui-même", Object.keys(FACADES).sort().join(",").replace(/^ai-setup\.mjs,/, "ai.mjs,") === "ai.mjs,clock.mjs,db.mjs,dns.mjs,email.mjs,forge.mjs,host.mjs,own-modules.mjs,registrar.mjs,storage.mjs");
  const forge = facadeGestures('node "$FORGE" archive --repo site\nnode "$FORGE" repository --repo site\nnode "$HOST" deploy --site site');
  check("un geste d'une façade que le garde-fou classe, à verbe qui demande toujours, est trouvé et demande ; une lecture et un verbe à double sens n'en sont pas", forge.length === 1 && forge[0].usual && letBy(forge).length === 0);
  check("... et un tel geste que le garde-fou laisserait passer serait dit", letBy(forge, () => null).length === 1);
}

console.log(`\n${checks - failures}/${checks} checks`);
if (failures) process.exit(1);
