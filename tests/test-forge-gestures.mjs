#!/usr/bin/env node
// test-forge-gestures.mjs - What a skill does on the forge, it says only once the forge confirms it
// (lot 7 inventory, 06/10/2026). /rotate-secret left behind the copy of CRON_SECRET that a project's
// repository keeps for its scheduled tasks, and every scheduled task answered 401 after a rotation;
// /add-collab said "removed" whenever the list could not be read, or ran past one page. Reads the
// skills' text: nothing reaches GitHub.
//
//   node tests/test-forge-gestures.mjs

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const lire = (...p) => readFileSync(join(ROOT, ...p), "utf8").replace(/\r\n/g, "\n");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${detail})` : ""}`);
}

// Since lot 7 (step 3d) the repository's copy goes through the forge's facade, which acts on the
// project's repository (its manifest's, else its folder's) and reads the secret's name back once
// written: the skill must go through it, the value on the standard input, never an argument.
const ROTATE = {
  "la copie du dépôt passe par la façade, valeur passée par un tube, jamais en argument": (t) =>
    t.includes(`printf '%s' "$NEW_VALUE" | node "$FORGE" set-secret --name CRON_SECRET`) && !/gh secret set/.test(t),
  "seulement quand le dépôt la tient, les noms lus par la façade": (t) => {
    const at = t.indexOf('node "$FORGE" set-secret --name CRON_SECRET');
    const read = t.lastIndexOf('node "$FORGE" secrets', at);
    return at > 0 && read > 0 && read > at - 2500 && /`names` with `CRON_SECRET`/.test(t);
  },
  "un envoi raté est dit, et le dépôt compté parmi ce qui n'est pas à jour": (t) =>
    /until the repository holds the new key, those tasks answer 401/.test(t) && /could not be read: nothing says its tasks do not use the key/.test(t),
};

// Since lot 7 (step 3c-i) the skill acts through the forge's facade, which reads every page,
// pending invitations included, and reads the list again after a change (the module's own recette
// and test-forge-solo.mjs run it): the skill must go through it, and say an unread list or an
// unconfirmed removal as such.
const COLLAB = {
  "les listes se lisent en entier": (t) =>
    t.includes('node "$FORGE" collaborators') && /reads every page, and lists the invitations not accepted yet/.test(t) && !/gh api/.test(t),
  "« retiré » ne se dit jamais par défaut": (t) => !/\|\|\s*echo\s+"?removed/.test(t) && /an unread list is not an empty one/.test(t) && /never "removed"/.test(t),
  "une invitation en attente est annulée": (t) => t.includes('node "$FORGE" remove --login') && /cancels the invitation not accepted yet/.test(t),
};

console.log("── /rotate-secret ──");
const rotate = lire("skills", "rotate-secret", "SKILL.md");
for (const [name, rule] of Object.entries(ROTATE)) check(name, rule(rotate));
console.log("\n── /add-collab ──");
const collab = lire("skills", "add-collab", "SKILL.md");
for (const [name, rule] of Object.entries(COLLAB)) check(name, rule(collab));

console.log("\n── Témoins : les anciens textes sont vus ──");
const OLD_COLLAB = [
  "gh api repos/{owner}/{repo}/collaborators -q '.[] | {login}'",
  "gh api repos/{owner}/{repo}/collaborators/{username} -X DELETE",
  'gh api repos/{owner}/{repo}/collaborators -q \'.[].login\' | grep -x "{username}" || echo "removed"',
].join("\n");
const passed = Object.entries(COLLAB).filter(([, rule]) => rule(OLD_COLLAB)).map(([n]) => n);
check("aucune règle de /add-collab ne laisse passer l'ancien texte", passed.length === 0, passed.join(" ; "));
const OLD_ROTATE = "### Push to the shared clock (`CRON_SECRET` only)\nnode register.mjs --rotate\n";
const passedRotate = Object.entries(ROTATE).filter(([, rule]) => rule(OLD_ROTATE)).map(([n]) => n);
check("aucune règle de /rotate-secret ne laisse passer l'ancien texte", passedRotate.length === 0, passedRotate.join(" ; "));
// The block of 3.4.7, which called the forge's own command line from the skill.
const OLD_ROTATE_347 = [
  "if grep -qs 'secrets.CRON_SECRET' \"$REPO_ROOT\"/.github/workflows/cron-*.yml; then",
  "  (cd \"$REPO_ROOT\" && printf '%s' \"$NEW_VALUE\" | gh secret set CRON_SECRET) && echo \"REPO_PUSH_OK\" || echo \"REPO_PUSH_FAILED\"",
  "fi",
  "- `REPO_PUSH_FAILED` → surface it: until the repository holds the new key, those tasks answer 401.",
].join("\n");
const passed347 = Object.entries(ROTATE).filter(([, rule]) => rule(OLD_ROTATE_347)).map(([n]) => n);
check("... ni le bloc de la 3.4.7, qui appelait l'outil de la forge depuis la skill", passed347.length < Object.keys(ROTATE).length && !ROTATE["la copie du dépôt passe par la façade, valeur passée par un tube, jamais en argument"](OLD_ROTATE_347), passed347.join(" ; "));

console.log(`\n${checks - failures}/${checks} checks`);
if (failures) process.exit(1);
