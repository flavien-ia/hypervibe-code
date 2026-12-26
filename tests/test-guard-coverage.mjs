#!/usr/bin/env node
// test-guard-coverage.mjs - The guardrail asks what each module and each facade says changes
// something (lot 8, step 7b). A module of the zone, registrar and sending capabilities declares, in
// meta.guard, its API's host, what a change looks like there in words, raw calls the guardrail must
// ask before (`asks`) and reads it must let by (`passes`); each of their contracts declares its
// facade's gestures (FACADE_GESTURES), every verb the facade answers written at least once. The
// facades of the database, the site, the storage, the AI keys, the clock and the forge
// are classed by the guardrail itself (GUARDED_FACADES in hooks/rules.mjs, R7: their contracts are
// frozen, and they had no declaration at all), and replayed the same way. Each
// declaration is replayed here through the guardrail's decide(), and through the permission table
// OpenCode reads instead of the hook, where this harness carries one. Every registrar host the rule
// keeps is declared by a module, or carries its reason; a reason a module has made stale is said.
// Each check first runs on declarations made up to be wrong (witnesses), and must say so: a check
// that cannot fail proves nothing. Reads the harness's own files: nothing runs, nothing is called.
//
//   node tests/test-guard-coverage.mjs

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openCodeSays as tableSays } from "./fixtures/opencode-glob.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { decide, GUARDED_FACADES, MANAGED_API_HOSTS, REGISTRAR_APIS } = await import(pathToFileURL(join(ROOT, "hooks", "rules.mjs")).href);

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` : ${String(detail).slice(0, 900)}` : ""}`);
}

/** What the hook answers a command line: ask, deny, or allow when it says nothing. */
const hookSays = (command) => decide(command)?.decision ?? "allow";

// OpenCode cannot run the hook: its permission table asks instead, the LAST matching rule winning,
// read with OpenCode's own matching, the model tests/test-hooks.mjs reads it with too
// (fixtures/opencode-glob.mjs; until R7 this recette kept an older model of its own).
const OPENCODE = join(ROOT, "hooks", "opencode.permission.json");
const table = existsSync(OPENCODE) ? (JSON.parse(readFileSync(OPENCODE, "utf8")).permission?.bash ?? {}) : null;
const openCodeSays = (command) => tableSays(table, command);

const REGISTRAR_HOSTS = REGISTRAR_APIS.map((r) => r.host);
const CAPABILITIES = [
  // A zone host or a sender is a managed API (rule 5b); a registrar has its own rule (5c), stricter.
  { name: "dns", facade: "dns.mjs", known: [...MANAGED_API_HOSTS, ...REGISTRAR_HOSTS] },
  { name: "registrar", facade: "registrar.mjs", known: REGISTRAR_HOSTS },
  { name: "email", facade: "email.mjs", known: [...MANAGED_API_HOSTS, ...REGISTRAR_HOSTS] },
];

/** What is wrong with one module's meta.guard, [] when nothing. `ask` and `openCode` answer a
 *  command line as the hook and the OpenCode table do (a witness passes its own). */
function guardProblems(meta, { known, ask = hookSays, openCode = null }) {
  const guard = meta?.guard;
  if (!Array.isArray(guard)) return ["no meta.guard"];
  if (meta.manual) return guard.length ? ["a registrar without an API declares hosts"] : [];
  // A dns module that delegates to the domain's registrar calls no API of its own: the registrar's
  // module declares its hosts (20/11/2026).
  if (meta.delegates === "registrar") return guard.length ? ["a module that delegates declares hosts"] : [];
  if (!guard.length) return ["an API, and no host declared"];
  const problems = [];
  for (const g of guard) {
    const host = String(g?.host ?? "");
    if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host)) {
      problems.push(`a host that is not one: ${host || "(empty)"}`);
      continue;
    }
    if (!known.includes(host)) problems.push(`${host}: unknown to the guardrail's rule`);
    if (typeof g.change !== "string" || g.change.trim().length < 12) problems.push(`${host}: what a change looks like there, not said in words`);
    if (!Array.isArray(g.asks) || !g.asks.length) problems.push(`${host}: no call the guardrail must ask before`);
    if (!Array.isArray(g.passes) || !g.passes.length) problems.push(`${host}: no read the guardrail must let by`);
    const at = new RegExp(`https://${host.replace(/\./g, "\\.")}(?=[/:?"'\\s]|$)`);
    for (const c of g.asks ?? []) {
      if (!at.test(c)) problems.push(`${host}: an example that calls elsewhere: ${c}`);
      else if (ask(c) !== "ask") problems.push(`${host}: let by: ${c}`);
      else if (openCode && openCode(c) !== "ask") problems.push(`${host}: OpenCode lets by: ${c}`);
    }
    for (const c of g.passes ?? []) {
      if (!at.test(c)) problems.push(`${host}: an example that calls elsewhere: ${c}`);
      else if (ask(c) !== "allow") problems.push(`${host}: asked for a read: ${c}`);
    }
  }
  return problems;
}

/** The registrar hosts of the rule that no module declares and that carry no reason, and the
 *  reasons a module's declaration has made stale. */
function registrarHostProblems(apis, declared) {
  const problems = [];
  for (const r of apis) {
    const by = declared.has(r.host);
    if (!by && !(typeof r.why === "string" && r.why.trim().length >= 12)) problems.push(`${r.host}: no module declares it, and no reason is written`);
    if (by && r.why) problems.push(`${r.host}: a module declares it, the reason kept for it is stale`);
  }
  return problems;
}

/** The verbs a facade answers, read in its switch (`case "x":`). */
const verbsOf = (text) => [...new Set([...text.matchAll(/^\s+case "([a-z][a-z-]*)":/gm)].map((m) => m[1]))];

/** What is wrong with a contract's FACADE_GESTURES, [] when nothing: a verb of the facade it does
 *  not classify (or one it classifies that the facade does not answer), a gesture that changes
 *  something let by, one that reads or adds asked, a verb the command line does not show let by. */
function facadeProblems(gestures, { capability, facade, verbs, ask = hookSays, openCode = null }) {
  if (!gestures || gestures.facade !== facade || !Array.isArray(gestures.asks) || !Array.isArray(gestures.passes)) return [`no FACADE_GESTURES for ${facade}`];
  const problems = [];
  const written = new Set([...gestures.asks, ...gestures.passes].map((g) => g.split(" ")[0]));
  for (const v of verbs) if (!written.has(v)) problems.push(`${v}: a verb of ${facade} the contract does not classify`);
  for (const v of written) if (!verbs.includes(v)) problems.push(`${v}: classified, and ${facade} does not answer it`);
  // The three ways the skills write a facade: its path, the plugin's path quoted, a variable the
  // command sets.
  const forms = (g) => [
    `node scripts/${capability}/${facade} ${g}`,
    `node "$PLUGIN_DIR/scripts/${capability}/${facade}" ${g}`,
    `F="$PLUGIN_DIR/scripts/${capability}/${facade}"\nnode "$F" ${g}`,
  ];
  const shown = (f) => f.replace("\n", " ; ");
  for (const g of gestures.asks) {
    for (const f of forms(g)) if (ask(f) !== "ask") problems.push(`let by: ${shown(f)}`);
    if (openCode && openCode(forms(g)[0]) !== "ask") problems.push(`OpenCode lets by: ${forms(g)[0]}`);
  }
  for (const g of gestures.passes) for (const f of forms(g)) if (ask(f) !== "allow") problems.push(`asked for what reads or adds: ${shown(f)}`);
  // A verb the command line does not show asks: the guardrail cannot tell what it would do.
  for (const hidden of [`node scripts/${capability}/${facade} "$VERB" example.fr`, `node scripts/${capability}/${facade} $VERB example.fr`]) {
    if (ask(hidden) !== "ask") problems.push(`a verb the command line does not show, let by: ${hidden}`);
    if (openCode && openCode(hidden) !== "ask") problems.push(`OpenCode lets by a verb the command line does not show: ${hidden}`);
  }
  return problems;
}

// ── Witnesses: declarations made up to be wrong, each must be said ──
console.log("── Témoins : des déclarations fausses, chacune dite ──");
{
  const known = [...MANAGED_API_HOSTS, ...REGISTRAR_HOSTS];
  const say = (meta, opts = {}) => guardProblems(meta, { known, ...opts }).join(" | ");
  check("un hôte que la règle ne connaît pas est dit", /unknown to the guardrail's rule/.test(say({ guard: [{ host: "api.inconnu.example", change: "anything but a read", asks: ['curl -s -X DELETE "https://api.inconnu.example/x"'], passes: ['curl -s "https://api.inconnu.example/x"'] }] })));
  check("un appel déclaré « demandé » que le garde-fou laisse passer est dit", /let by:/.test(say({ guard: [{ host: "api.cloudflare.com", change: "a creation, said wrongly", asks: ['curl -s -X POST "https://api.cloudflare.com/client/v4/zones/z1/dns_records" --data @-'], passes: ['curl -s "https://api.cloudflare.com/client/v4/zones"'] }] })));
  check("une lecture déclarée que le garde-fou demande est dite", /asked for a read/.test(say({ guard: [{ host: "api.resend.com", change: "a DELETE, said as a read", asks: ['curl -s -X DELETE "https://api.resend.com/domains/d1"'], passes: ['curl -s -X DELETE "https://api.resend.com/api-keys/k1"'] }] })));
  check("un exemple qui appelle ailleurs que son hôte est dit", /calls elsewhere/.test(say({ guard: [{ host: "api.gandi.net", change: "a method other than GET", asks: ['curl -s -X PUT "https://api.lws.net/v1/domain/example.fr/dns" --data @-'], passes: ['curl -s "https://api.gandi.net/v5/domain/domains"'] }] })));
  check("une API sans hôte déclaré est dite, un registraire manuel qui en déclare un aussi", /no host declared/.test(say({ guard: [] })) && /without an API/.test(say({ manual: true, guard: [{ host: "api.gandi.net" }] })) && say({ manual: true, guard: [] }) === "");
  check("sans exemples ni mots, c'est dit", /not said in words/.test(say({ guard: [{ host: "api.gandi.net" }] })) && /no call the guardrail must ask/.test(say({ guard: [{ host: "api.gandi.net" }] })));
  if (table) check("un appel que la table OpenCode laisse passer est dit", /OpenCode lets by/.test(say({ guard: [{ host: "api.cloudflare.com", change: "a DELETE, a PUT or a PATCH", asks: ['curl -s -X DELETE "https://api.cloudflare.com/client/v4/zones/z1"'], passes: ['curl -s "https://api.cloudflare.com/client/v4/zones"'] }] }, { openCode: () => "allow" })));
  const hosts = registrarHostProblems([{ host: "api.registraire.example" }, { host: "api.gandi.net", why: "an old address, kept for a curl" }], new Set(["api.gandi.net"])).join(" | ");
  check("un hôte de registraire sans module ni raison est dit, une raison périmée aussi", /api\.registraire\.example: no module declares it/.test(hosts) && /api\.gandi\.net: a module declares it/.test(hosts));
  const gestures = { facade: "dns.mjs", asks: ["delete-record example.fr r1"], passes: ["records example.fr", "purge example.fr"] };
  const facade = facadeProblems(gestures, { capability: "dns", facade: "dns.mjs", verbs: ["records", "delete-record", "remove-route"] }).join(" | ");
  check("un verbe de la façade que le contrat ne classe pas est dit, et un verbe classé qu'elle ne connaît pas", /remove-route: a verb of dns\.mjs the contract does not classify/.test(facade) && /purge: classified, and dns\.mjs does not answer it/.test(facade));
  const lenient = facadeProblems({ facade: "dns.mjs", asks: ["delete-record example.fr r1"], passes: ["records example.fr"] }, { capability: "dns", facade: "dns.mjs", verbs: ["records", "delete-record"], ask: () => "allow" }).join(" | ");
  check("un geste de façade que le garde-fou laisse passer est dit, sous ses trois formes, et le verbe caché aussi", (lenient.match(/let by: /g) ?? []).length >= 3 && /does not show, let by/.test(lenient));
  const strict = facadeProblems({ facade: "dns.mjs", asks: ["delete-record example.fr r1"], passes: ["records example.fr"] }, { capability: "dns", facade: "dns.mjs", verbs: ["records", "delete-record"], ask: () => "ask" }).join(" | ");
  check("un geste qui lit ou ajoute, demandé, est dit", /asked for what reads or adds/.test(strict));
  check("le verbe des façades est lu dans leur aiguillage", verbsOf('switch (verb) {\n    case "zones":\n      return 1;\n    case "delete-zone": {\n').join(",") === "zones,delete-zone");
}

// ── The modules ──
console.log("\n── Les modules : chaque hôte déclaré, chaque exemple rejoué (règles 5b et 5c) ──");
const declaredRegistrarHosts = new Set();
for (const cap of CAPABILITIES) {
  const dir = join(ROOT, "scripts", cap.name, "providers");
  const providers = readdirSync(dir).filter((p) => existsSync(join(dir, p, "index.mjs"))).sort();
  for (const p of providers) {
    const { meta } = await import(pathToFileURL(join(dir, p, "index.mjs")).href);
    const problems = guardProblems(meta, { known: cap.known, openCode: table ? openCodeSays : null });
    const asked = (meta?.guard ?? []).reduce((n, g) => n + (g.asks?.length ?? 0), 0);
    const read = (meta?.guard ?? []).reduce((n, g) => n + (g.passes?.length ?? 0), 0);
    check(`${cap.name}/${p} : ${meta?.manual ? "sans API, aucun hôte déclaré" : `${asked} appels demandés, ${read} lectures laissées${table ? " (et la table OpenCode demande les mêmes)" : ""}`}`, problems.length === 0, problems.join(" | "));
    if (cap.name === "registrar") for (const g of meta?.guard ?? []) declaredRegistrarHosts.add(g.host);
  }
}
{
  const problems = registrarHostProblems(REGISTRAR_APIS, declaredRegistrarHosts);
  const without = REGISTRAR_APIS.filter((r) => !declaredRegistrarHosts.has(r.host)).length;
  check(`chaque hôte de registraire de la règle est déclaré par un module (${REGISTRAR_APIS.length - without}) ou porte sa raison (${without})`, problems.length === 0, problems.join(" | "));
}

// ── The facades ──
console.log("\n── Les façades : chaque verbe classé, chaque geste qui change demandé ──");
for (const cap of CAPABILITIES) {
  const { FACADE_GESTURES } = await import(pathToFileURL(join(ROOT, "scripts", cap.name, "contract.mjs")).href);
  const verbs = verbsOf(readFileSync(join(ROOT, "scripts", cap.name, cap.facade), "utf8"));
  const problems = facadeProblems(FACADE_GESTURES, { capability: cap.name, facade: cap.facade, verbs, openCode: table ? openCodeSays : null });
  check(`${cap.facade} : ${verbs.length} verbes classés, ${FACADE_GESTURES?.asks?.length ?? 0} gestes demandés (chemin écrit, chemin du plugin, variable), un verbe caché demandé${table ? ", la table OpenCode d'accord" : ""}`, verbs.length > 0 && problems.length === 0, problems.join(" | "));
}
// The facades the guardrail classes itself (R7): the same replay, every verb of each facade classed.
const guarded = Object.entries(GUARDED_FACADES ?? {});
check("le garde-fou classe lui-même les façades de la base, du site, du stockage, de l'IA, de l'horloge et de la forge, et la commande des modules de la personne", guarded.map(([c]) => c).sort().join(",") === "ai,clock,db,forge,host,stack,storage");
for (const [capability, gestures] of guarded) {
  const verbs = verbsOf(readFileSync(join(ROOT, "scripts", capability, gestures.facade), "utf8"));
  const problems = facadeProblems(gestures, { capability, facade: gestures.facade, verbs, openCode: table ? openCodeSays : null });
  check(`${gestures.facade} : ${verbs.length} verbes classés, ${gestures.asks.length} gestes demandés (chemin écrit, chemin du plugin, variable), un verbe caché demandé${table ? ", la table OpenCode d'accord" : ""}`, verbs.length > 0 && problems.length === 0, problems.join(" | "));
}
if (!table) console.log("(ce harnais n'a pas de table OpenCode : le crochet seul répond)");

console.log(`\n${checks - failures}/${checks} checks`);
if (failures) process.exit(1);
