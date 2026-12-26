#!/usr/bin/env node
// test-clock-skills.mjs - What the skills make Claude type about the clock.
//
// A skill is prose, and prose invents: a verb the facade does not have, a flag it does not read,
// a script that left the harness. The model would copy the command, and the person would get an
// error in place of a scheduled task. This recette reads every SKILL.md and holds that:
//   - every command of the clock facade a skill writes names a verb the facade has, with flags
//     that verb reads (scripts/clock/clock.mjs), and the same for the script that schedules a
//     project's route (scripts/clock/schedule-route.mjs);
//   - no skill calls a script of the clock that left the harness, reads the clock's own folder,
//     or its administration key: everything goes through the facade (lot 6, step 3);
//   - a value never sits in a command of the clock (rule 2 of scripts/clock/contract.mjs).
// Read-only, no network.
//
//   node tests/test-clock-skills.mjs

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
import { startSkillDir, startText } from "./_start-texts.mjs";
const SKILLS = join(ROOT, "skills");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${detail})` : ""}`);
}

// ── What the facade really offers, read in its source ─────────────────────
const facade = readFileSync(join(ROOT, "scripts", "clock", "clock.mjs"), "utf8");
// (`providers`, `use` and `settle` are answered before a clock is opened: they have no `case`.)
const VERBS = new Set([...facade.matchAll(/case "([a-z-]+)":/g)].map((m) => m[1]).concat(["providers", "use", "settle"]));
// --machine: the clock of this machine, for the account's gestures (final review, 4.4).
const EVERYWHERE = ["--project-dir", "--machine"];
const FLAGS = {
  use: ["--unset"],
  settle: ["--dry-run"],
  setup: ["--dry-run", "--recipient", "--sender", "--sender-name", "--email-provider", "--lang"],
  update: ["--dry-run"],
  migrate: ["--dry-run"],
  register: ["--dry-run", "--shared-schedule"],
  retarget: ["--dry-run", "--project", "--to-origin"],
  jobs: ["--project"],
  unregister: ["--project", "--account", "--task"],
  retire: ["--former", "--dry-run"],
  trigger: ["--project", "--account", "--task"],
  pause: ["--project", "--account", "--task"],
  resume: ["--project", "--account", "--task"],
  "renew-keys": ["--project", "--task"],
  logs: ["--project", "--account", "--task", "--since"],
  "last-runs": ["--since"],
  "watch-status": ["--repo"],
  "watch-setup": ["--dry-run", "--repo", "--schedule", "--rotate-key", "--replace-customised", "--no-run"],
  "watch-run": ["--repo"],
  "watch-notify": ["--repo"],
  inventory: ["--project"],
  snapshot: ["--project"],
  remove: ["--project", "--confirm"],
};
const ROUTE_FLAGS = ["--web-dir", "--project", "--task", "--schedule", "--project-dir", "--url", "--timezone", "--route-only", "--dry-run"];
// Each flag of the table must be one the facade reads: a flag written here by mistake would let a
// skill use it for nothing.
{
  const read = new Set([...facade.matchAll(/flags(?:\.([a-z]+)\b|\["([a-z-]+)"\])/g)].map((m) => `--${m[1] ?? m[2]}`));
  const unknown = [...new Set(Object.values(FLAGS).flat().concat(EVERYWHERE))].filter((f) => !read.has(f));
  check("chaque drapeau que cette recette accepte est lu par la facade", unknown.length === 0, unknown.join(", "));
  const route = readFileSync(join(ROOT, "scripts", "clock", "schedule-route.mjs"), "utf8");
  const routeRead = ROUTE_FLAGS.filter((f) => f === "--dry-run" ? /key === "dry-run"/.test(route) : new RegExp(`f(?:\\.${f.slice(2)}\\b|\\["${f.slice(2)}"\\])`).test(route));
  check("... et ceux du script de la route planifiee aussi", routeRead.length === ROUTE_FLAGS.length, ROUTE_FLAGS.filter((f) => !routeRead.includes(f)).join(", "));
  check("la facade a bien les verbes attendus", ["status", "setup", "update", "jobs", "register", "unregister", "trigger", "put-secret", "refresh-secrets", "migrate", "last-runs", "remove", "local"].every((v) => VERBS.has(v)), [...VERBS].join(" "));
  // The three verbs added by hand above are really the facade's: answered before the switch.
  const early = ["providers", "use", "settle"].filter((v) => !new RegExp(`cmd === "${v}"`).test(facade));
  check("... et ceux qu'elle rend avant d'ouvrir une horloge existent bien", early.length === 0, early.join(", "));
}

// ── Every command a skill writes ──────────────────────────────────────────
const skills = readdirSync(SKILLS).filter((n) => existsSync(join(SKILLS, n, "SKILL.md")));
const wrongVerb = [];
const wrongFlag = [];
const valueInCommand = [];
// The alert channel says the language of its alerts (decision 4 of the pass before lot 9): a
// setup that gives the channel's two addresses gives it too.
const setupNoLang = [];
let channelSetups = 0;
let commands = 0;
// The facade as a skill writes it: its path (quoted or not), or the shell variable set to it.
// (Spaces only after it: a line break ends the command, the next line is another one.)
const CALL = /(?:clock\.mjs"?|"\$CLOCK"|\$CLOCK\b)[ \t]+([^`\n]*)/g;
const ROUTE_CALL = /schedule-route\.mjs"?[ \t]+([^`\n]*)/g;
const words = (rest) => rest.split(/\s+/).filter(Boolean);
for (const name of skills) {
  // A command written over several lines (a backslash at the end of each) is ONE command: its
  // flags on the following lines are read too (a mutation showed they were not).
  const text = (name === basename(startSkillDir(ROOT)) ? startText(ROOT) : readFileSync(join(SKILLS, name, "SKILL.md"), "utf8")).replace(/\\\r?\n[ \t]*/g, " ");
  for (const m of text.matchAll(CALL)) {
    const tokens = words(m[1]);
    const verb = (tokens[0] ?? "").replace(/[`'",.;:)]+$/, "");
    // A mention of the file with no command after it (a sentence, a closing parenthesis).
    if (!/^[a-z][a-z-]*$/.test(verb)) continue;
    // Prose that follows the file's name ("clock.mjs gives", "clock.mjs is") is not a command:
    // a command is a verb the facade has, or looks like one inside a code span or a code block.
    const inCode = /`[^`\n]*$/.test(text.slice(Math.max(0, m.index - 200), m.index)) || /^\s*(?:node|printf|result=|[A-Z_]+=|\||&&)/m.test(text.slice(text.lastIndexOf("\n", m.index) + 1, m.index + 1));
    if (!VERBS.has(verb)) {
      if (inCode) wrongVerb.push(`${name}: ${verb}`);
      continue;
    }
    commands += 1;
    const allowed = new Set([...(FLAGS[verb] ?? []), ...EVERYWHERE]);
    for (const t of tokens.slice(1)) {
      const flag = /^(--[a-z-]+)/.exec(t)?.[1];
      if (flag && !allowed.has(flag)) wrongFlag.push(`${name}: ${verb} ${flag}`);
    }
    // put-secret takes a NAME and nothing else: a second word would be a value in an argument.
    if (verb === "setup" && tokens.includes("--recipient") && tokens.includes("--sender")) {
      channelSetups += 1;
      if (!tokens.includes("--lang")) setupNoLang.push(`${name}: setup`);
    }
    if (verb === "put-secret") {
      const after = tokens.slice(1).filter((t) => !t.startsWith("--") && !/^[|&;)<>`]/.test(t));
      const extra = after.slice(1).filter((t) => !/^[|&;)<>`]/.test(t) && !/^(?:\(|then|and|,|:)/.test(t));
      if (after.length > 1 && /^[A-Za-z0-9$"'{<]/.test(extra[0] ?? "") && !/^(?:\(|\[|on|with|after|before|from|is|the|to|for|when|puts?|reads?|takes?)\b/i.test(extra[0])) valueInCommand.push(`${name}: put-secret ${after.slice(0, 2).join(" ")}`);
    }
  }
  for (const m of text.matchAll(ROUTE_CALL)) {
    commands += 1;
    for (const t of words(m[1])) {
      const flag = /^(--[a-z-]+)/.exec(t)?.[1];
      if (flag && !ROUTE_FLAGS.includes(flag)) wrongFlag.push(`${name}: schedule-route.mjs ${flag}`);
    }
  }
}
check("les skills ecrivent bien des commandes de l'horloge (la recette lit quelque chose)", commands >= 20, `${commands} commandes lues`);
check("chaque commande de la facade ecrite dans une skill nomme un verbe qu'elle a", wrongVerb.length === 0, [...new Set(wrongVerb)].join(" | "));
check("... avec des drapeaux que ce verbe lit", wrongFlag.length === 0, [...new Set(wrongFlag)].join(" | "));
check("put-secret ne recoit qu'un NOM : jamais une valeur en argument (regle 2)", valueInCommand.length === 0, valueInCommand.join(" | "));
check("chaque mise en place qui pose le canal d'alerte en dit la langue, --lang (decision 4 de la passe avant le lot 9)", channelSetups >= 2 && setupNoLang.length === 0, `${channelSetups} | ${setupNoLang.join(" | ")}`);

// ── What left the harness, and what belongs to the clock's module ─────────
const GONE = [
  [/shared-worker\/(?:ensure|register|worker-check|migrate-live)\.mjs/, "un script de l'horloge retire"],
  [/count-cf-cron-slots/, "le compteur de declencheurs retire (clock.mjs slots)"],
  [/HYPERVIBE_JOBS_ADMIN_TOKEN/, "la cle d'administration de l'horloge (elle vit au coffre, la facade la lit)"],
  [/\.hypervibe-jobs/, "le dossier de l'horloge (l'affaire de son module)"],
  [/\bjobs\.js\b/, "le registre de l'horloge lu a la main (clock.mjs jobs)"],
];
for (const [pattern, what] of GONE) {
  const where = skills.filter((n) => pattern.test(readFileSync(join(SKILLS, n, "SKILL.md"), "utf8")));
  check(`aucune skill ne touche plus : ${what}`, where.length === 0, where.join(", "));
}
{
  // The value of a secret reaches the clock on the standard input: every put-secret a skill
  // writes as a command has a pipe before it on its line.
  const naked = [];
  for (const name of skills) {
    for (const line of readFileSync(join(SKILLS, name, "SKILL.md"), "utf8").split(/\r?\n/)) {
      if (!/(?:clock\.mjs"?|"\$CLOCK")\s+put-secret\s+[A-Z_<]/.test(line)) continue;
      // A sentence that only names the command (in a code span, no pipe expected) is prose.
      const command = /^\s*(?:printf|echo|[A-Z_]+=|node|\[|V=|.*\|\s*node)/.test(line) || /printf/.test(line);
      if (command && !/\|\s*node\b/.test(line)) naked.push(`${name}: ${line.trim().slice(0, 90)}`);
    }
  }
  check("chaque put-secret ecrit comme une commande recoit sa valeur par un tube, jamais autrement", naked.length === 0, naked.join(" | "));
}
{
  // The skill that changes a project's CRON_SECRET carries it to the clock (the tasks answered
  // 401 until 3.3.9), through the facade.
  const rotate = existsSync(join(SKILLS, "rotate-secret", "SKILL.md")) ? readFileSync(join(SKILLS, "rotate-secret", "SKILL.md"), "utf8") : "";
  check("/rotate-secret porte le nouveau CRON_SECRET jusqu'a l'horloge, par la facade", /put-secret\s+CRON_SECRET_/.test(rotate) && /\|\s*node[^\n]*(?:clock\.mjs|\$CLOCK)[^\n]*put-secret/.test(rotate));
}

// ── Rule 12: the clock is its account's, a skill never closes it on what one machine holds ──
{
  // `heldHere` says whether THIS machine has a working copy of the clock: it belongs to `local`
  // (what a machine knows for free), never to a decision taken on `status`. What really closes a
  // clock to a machine has a reason of its own.
  const closes = [];
  const blind = [];
  for (const name of skills) {
    const text = readFileSync(join(SKILLS, name, "SKILL.md"), "utf8");
    if (text.split(/\r?\n/).some((line) => /heldHere/.test(line) && /state: "deployed"/.test(line))) closes.push(name);
    // A skill that reads where the clock stands, to change it afterwards, names the two reasons
    // that stop a change from this machine.
    if (/(?:clock\.mjs"?|"\$CLOCK")\s+status/.test(text) && /state: "deployed"/.test(text)) {
      for (const reason of ["held-elsewhere", "ahead"]) if (!text.includes(`"${reason}"`)) blind.push(`${name}: ${reason}`);
    }
  }
  check("aucune skill ne ferme l'horloge parce que ce poste n'en tient pas le dossier (regle 12)", closes.length === 0, closes.join(", "));
  check("chaque skill qui lit l'etat de l'horloge nomme ce qui la ferme vraiment a un poste : une horloge d'avant, une horloge plus recente que ce harnais", blind.length === 0, blind.join(" | "));
}

// ── The target of a database's backup comes from the database's facade ────
{
  // `db.mjs backup-target` says what a clock must know of a database to back it up: its
  // identifier for one provider, also where its copies go for another. A skill that composes a
  // target by hand registers a backup a clock may refuse, or one made for the wrong place (two
  // skills still did, found on 02/10/2026).
  const byHand = [];
  const takers = [];
  for (const name of skills) {
    const text = readFileSync(join(SKILLS, name, "SKILL.md"), "utf8");
    const lines = text.split(/\r?\n/).filter((line) => /"job":"snapshot"/.test(line));
    if (!lines.length) continue;
    takers.push(name);
    if (lines.some((line) => !/"target":<TARGET>\}/.test(line)) || !/db\.mjs" backup-target /.test(text)) byHand.push(name);
  }
  check("aucune skill n'ecrit la cible d'une sauvegarde a la main : elle la demande a la facade de la base", byHand.length === 0, byHand.join(", "));
  // Where a skill of this harness registers backups, the recette reads at least that one.
  const registers = existsSync(join(SKILLS, "add-backup-db", "SKILL.md")) && /clock\.mjs/.test(readFileSync(join(SKILLS, "add-backup-db", "SKILL.md"), "utf8"));
  check("... et la recette lit bien les inscriptions de sauvegarde de ce harnais", !registers || takers.includes("add-backup-db"), takers.join(", "));
}

// ── The quota watch's part of the database account (3.4.8, carried into the couture) ──
{
  // A database provider may refuse to list the account's databases when the watch names no part of
  // it (400 "org_id is required" for some accounts, 08/10/2026): the watch then reads none. It is
  // completed wherever it is found without one, and only with a part the database's facade says is
  // settled, never a guess among several.
  const read = (n) => (existsSync(join(SKILLS, n, "SKILL.md")) ? readFileSync(join(SKILLS, n, "SKILL.md"), "utf8") : "");
  const quotas = read("quotas");
  const update = read("update-hypervibe-code") || read("update-hypervibe-code-enterprise");
  const completes = (t) => /db\.mjs" scope\r?\n/.test(t) && /`settled: true` (?:with an|avec un) `id`/.test(t) && /"dbScope":"<id>"/.test(t);
  check("/quotas complete une veille enregistree sans la partie du compte de la base, seulement quand la facade de la base la dit reglee", completes(quotas) && /`module\.target` (?:carries no|ne porte pas de) `dbScope`/.test(quotas));
  check("... la mise a jour du harnais aussi, apres le controle de l'horloge", completes(update) && update.indexOf('db.mjs" scope') > update.indexOf("update --dry-run"));
  check("... et une inscription ne nomme cette partie que reglee ET connue", /`settled` (?:is `true` and its `id` is not `null`|vaut `true` et que son `id` n'est pas `null`)/.test(quotas));
}

// ── The account's gestures name the machine's clock (final review, 4.4) ───
{
  // /start-hypervibe-code, /update-hypervibe-code and the adoption of an earlier version's clocks act on the account's
  // shared clock, from whatever folder they run in: every call of the facade there carries
  // --machine, or names the project's folder it is about (--project-dir).
  const bare = [];
  for (const name of ["start-hypervibe-code", "update-hypervibe-code", "_migrate-workers", "quotas"]) {
    if (!existsSync(join(SKILLS, name, "SKILL.md"))) continue;
    const text = (name === "start-hypervibe-code" ? startText(ROOT) : readFileSync(join(SKILLS, name, "SKILL.md"), "utf8")).replace(/\\\r?\n[ \t]*/g, " ");
    for (const m of text.matchAll(CALL)) {
      const tokens = words(m[1]);
      const verb = (tokens[0] ?? "").replace(/[`'",.;:)]+$/, "");
      if (!VERBS.has(verb)) continue;
      // Its own words only: what follows a pipe or a closing mark is another command.
      const end = tokens.findIndex((t, i) => i > 0 && /^[|&;)`]/.test(t));
      const own = tokens.slice(1, end === -1 ? undefined : end);
      if (!own.includes("--machine") && !own.includes("--project-dir")) bare.push(`${name}: ${verb}`);
    }
  }
  check("les gestes de compte (/start-hypervibe-code, /update-hypervibe-code, _migrate-workers, /quotas) passent --machine a chaque appel de l'horloge, ou nomment le dossier du projet (revue finale 4.4)", bare.length === 0, bare.join(" | "));
  const update = existsSync(join(SKILLS, "update-hypervibe-code", "SKILL.md")) ? readFileSync(join(SKILLS, "update-hypervibe-code", "SKILL.md"), "utf8") : "";
  check("... et /update-hypervibe-code dit a part la mise a niveau de l'horloge propre a un projet, jamais comme celle de l'horloge partagee", !update || (/\*\*A project on a clock of its own\.\*\*/.test(update) && /update --dry-run --project-dir "<that folder>"/.test(update) && /never as the shared clock's/.test(update)));
}

// ── Every key made with an end date gets its reminder (control of 4.0.0, no. 17) ───
{
  const of = (name) => (existsSync(join(SKILLS, name, "SKILL.md")) ? readFileSync(join(SKILLS, name, "SKILL.md"), "utf8") : "");
  const said = (name) => [...of(name).matchAll(/printf '%s' '(\{[^\n]*?"kind":"expiry"[^\n]*?\})' \| node "\$CLOCK" register/g)].map((m) => JSON.parse(m[1]));
  const WANTED = { "add-email": ["email-key"], "_ensure-ai": ["ai-key"], "rotate-secret": ["db-connection", "ci-key", "email-key"] };
  const lacking = Object.entries(WANTED).flatMap(([name, whats]) => whats.filter((what) => !said(name).some((j) => j.what === what && j.task === `expiry-${what}` && /^<[A-Za-z.]*[eE]xpiresAt>$/.test(j.expiresAt))).map((what) => `${name}: ${what}`));
  check("les skills qui font une cle a echeance inscrivent son rappel : la cle d'envoi, la cle d'IA du site (n° 17)", lacking.length === 0, lacking.join(" | "));
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) process.exit(1);
