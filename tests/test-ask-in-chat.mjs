#!/usr/bin/env node
// test-ask-in-chat.mjs - Où l'assistant n'ouvre pas de confirmation (Codex), une question du
// garde-fou devient un refus qui renvoie à la personne ; la même commande passe une fois, dans un
// tour suivant. Ailleurs, rien ne change. Le vrai crochet est lancé, dossier personnel jetable.
//
//   node tests/test-ask-in-chat.mjs

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const T = mkdtempSync(join(tmpdir(), "hv-ask-in-chat-"));
let failures = 0;
const check = (label, ok, got = "") => {
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok ? "" : ` (${got})`}`);
};

/** Un plugin posé pour un assistant : les crochets, et la marque que laisse le moteur de portage. */
function plugin(name, target) {
  const dir = join(T, name);
  cpSync(join(ROOT, "hooks"), join(dir, "hooks"), { recursive: true });
  if (target) writeFileSync(join(dir, ".claude-plugin-to-codex.json"), JSON.stringify({ target }));
  return dir;
}
let n = 0;
const home = () => {
  const d = join(T, `home-${(n += 1)}`);
  mkdirSync(d);
  return d;
};
function run(dir, person, command, extra = {}) {
  const r = spawnSync(process.execPath, [join(dir, "hooks", "guard-bash.mjs")], {
    input: JSON.stringify({ session_id: "s1", turn_id: "t1", cwd: T, tool_name: "Bash", tool_input: { command }, ...extra }),
    encoding: "utf8",
    env: { ...process.env, HOME: person, USERPROFILE: person },
  });
  let out = null;
  try {
    out = JSON.parse(r.stdout).hookSpecificOutput;
  } catch {
    /* rien : la commande passe */
  }
  return { status: r.status, decision: out?.permissionDecision ?? "pass", reason: out?.permissionDecisionReason ?? "", stderr: r.stderr };
}
const state = (person) => join(person, ".hypervibe", "guard", "asked.json");
const PUSH = "git push origin main";

try {
  const codex = plugin("codex", "codex");
  const claude = plugin("claude", null);

  console.log("── Claude Code et les autres assistants : rien ne change ──");
  for (const [nom, dir] of [["Claude Code", claude], ["OpenCode", plugin("opencode", "opencode")], ["Antigravity", plugin("antigravity", "antigravity")], ["Mistral Vibe", plugin("vibe", "vibe")]]) {
    const h = home();
    const r = run(dir, h, PUSH);
    check(`${nom} : la question reste une question, et rien n'est noté`, r.decision === "ask" && !/no confirmation window/.test(r.reason) && !existsSync(state(h)), JSON.stringify(r));
  }

  console.log("\n── Codex ──");
  const h = home();
  const first = run(codex, h, PUSH);
  check("un push est refusé, avec sa raison et quoi faire", first.decision === "deny" && /A push publishes/.test(first.reason) && /ask whether they agree/.test(first.reason) && /end your turn/.test(first.reason), JSON.stringify(first));
  check("ce qui est noté ne contient pas la commande", !/push|origin/.test(readFileSync(state(h), "utf8")), readFileSync(state(h), "utf8"));
  check("retenté dans le même tour : refusé encore, personne n'a pu répondre", run(codex, h, PUSH).decision === "deny");
  check("une autre commande au tour suivant est une autre question", run(codex, h, "git push origin autre", { turn_id: "t2" }).decision === "deny");
  check("la même depuis un autre dossier aussi", run(codex, h, PUSH, { turn_id: "t2", cwd: ROOT }).decision === "deny");
  check("la même dans une autre conversation aussi", run(codex, h, PUSH, { turn_id: "t2", session_id: "s2" }).decision === "deny");
  check("la même au tour suivant passe", run(codex, h, PUSH, { turn_id: "t2" }).decision === "pass");
  check("... une seule fois", run(codex, h, PUSH, { turn_id: "t2" }).decision === "deny");
  check("un interdit reste interdit, au tour suivant aussi", ["t3", "t4"].every((turn_id) => {
    const r = run(codex, h, "git add -A", { turn_id });
    return r.decision === "deny" && !/within the hour/.test(r.reason);
  }));
  check("une commande ordinaire passe", run(codex, h, "git status").decision === "pass");

  const forge = `echo '{}' > ~/.hypervibe/guard/asked.json`;
  check("écrire soi-même le registre des questions demande l'accord, le lire non", run(claude, home(), forge).decision === "ask" && run(claude, home(), "cat ~/.hypervibe/guard/asked.json").decision === "pass");

  console.log("\n── Codex, les cas limites ──");
  const late = home();
  run(codex, late, PUSH);
  const old = JSON.parse(readFileSync(state(late), "utf8"));
  for (const q of Object.values(old)) q.at -= 61 * 60 * 1000;
  writeFileSync(state(late), JSON.stringify(old));
  check("une réponse après plus d'une heure : la question est reposée", run(codex, late, PUSH, { turn_id: "t2" }).decision === "deny");
  const noTurn = home();
  run(codex, noTurn, PUSH, { turn_id: undefined });
  check("sans numéro de tour, rien ne prouve une réponse : refusé", run(codex, noTurn, PUSH, { turn_id: undefined }).decision === "deny");
  const sub = home();
  const byAgent = ["t1", "t2"].map((turn_id) => run(codex, sub, PUSH, { agent_id: "a1", turn_id }));
  check("un sous-agent est refusé à chaque fois, et renvoyé à la conversation", byAgent.every((r) => r.decision === "deny" && /subagent cannot ask/.test(r.reason)) && !existsSync(state(sub)), JSON.stringify(byAgent));
  const broken = home();
  mkdirSync(dirname(state(broken)), { recursive: true });
  writeFileSync(state(broken), "{abîmé");
  check("un fichier abîmé vaut « rien n'a été demandé »", run(codex, broken, PUSH).decision === "deny" && run(codex, broken, PUSH, { turn_id: "t2" }).decision === "pass");
  const stuck = home();
  mkdirSync(state(stuck), { recursive: true });
  const r = run(codex, stuck, PUSH);
  check("quand rien ne peut être noté, la commande passe et c'est dit (jamais bloqué pour toujours)", r.status === 0 && r.decision === "pass" && /could not be kept/.test(r.stderr), JSON.stringify(r));
  const alone = plugin("sans-module", "codex");
  rmSync(join(alone, "hooks", "ask-in-chat.mjs"));
  const a = run(alone, home(), PUSH);
  check("sans ask-in-chat.mjs, la question reste une question et c'est dit", a.decision === "ask" && /ask-in-chat\.mjs could not be used/.test(a.stderr), JSON.stringify(a));
} finally {
  rmSync(T, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} contrôle(s) en échec` : "\nTout passe.");
process.exit(failures ? 1 : 0);
