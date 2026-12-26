#!/usr/bin/env node
// test-ai-contract.mjs - The AI capability (scripts/ai/contract.mjs, 22/11/2026): its lists, every
// module that conforms to them, and the facade, played with its boundaries replaced (the vault, the
// provider, the push to the host: fixtures/fake-ai-boundary.mjs, noted and never reached).
//
// Lot A of the European agent: nothing changes for anyone. The recette's witness: the key a project
// of the default stack gets THROUGH THE FACADE is written exactly as the key script has always
// written it (same file, same variable, same calls outside), and a refusal keeps its exit code and
// its reason. No network, no vault, no host.
//
//   node tests/test-ai-contract.mjs

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = join(ROOT, "scripts");
const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);

const contract = await load("ai/contract.mjs");
// Which harness this copy runs in: the person's, or an organisation's administrator's or
// collaborator's (the same recette in the three, 30/11/2026; where a key is written differs).
// Le nom du dossier du harnais dans la couture : le manifeste d'un harnais d'organisation porte hypervibe-code-enterprise-<h> depuis la 3.5.0.
const harness = JSON.parse(readFileSync(join(ROOT, ".claude-plugin", "plugin.json"), "utf8")).name.replace(/^hypervibe-code-enterprise-/, "hypervibe-enterprise-").replace(/^hypervibe-code$/, "hypervibe");
const { CAPABILITIES, COMMON_VERBS, assertModule, costProblems, prepareProblems } = await load("stack/contract.mjs");
const { PRESETS } = await load("stack/preset.mjs");

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 400)})`}`);
}

// ── 1. the lists ─────────────────────────────────────────────────────────────
console.log("── Le contrat ──");
check("les verbes obligatoires sont ceux du contrat validé le 22/11/2026", JSON.stringify(contract.MANAGEMENT.required) === JSON.stringify(["models", "estimate", "endpoint", "createKey", "listKeys", "revokeKey"]), JSON.stringify(contract.MANAGEMENT.required));
check("... et les facultatifs", JSON.stringify(contract.MANAGEMENT.optional) === JSON.stringify(["usage", "setCap", "projectAccess"]));
check("la variable neutre de la clé, pour les projets faits à partir du contrat", contract.ENV.apiKey === "AI_API_KEY" && Object.keys(contract.ENV).length === 1);
check("les gammes et les sortes de modèles", contract.TIERS.join(",") === "free,eco,quality" && contract.KINDS.join(",") === "chat,embedding");
check("les mots d'un refus, les mêmes pour tous les modules", Object.values(contract.REASONS).sort().join(",") === "admin-gesture,key-absent,rights,vault-locked,vault-unreadable");
check("la capacité est enregistrée auprès du résolveur, choisie par projet, le module d'aujourd'hui par défaut", CAPABILITIES.ai?.scope === "project" && CAPABILITIES.ai?.fallback === "openrouter");
check("la pile Performance la nomme avec son module d'aujourd'hui", PRESETS.perf.modules.ai === "openrouter");
{
  const e = contract.estimateOf({ input: 1, output: 5 }, { tokensEntree: 1_000_000, tokensSortie: 0 }, 10, 1);
  check("une estimation : prix au million, appels par jour, trente jours", Math.abs(e.perCall - 1) < 1e-9 && Math.abs(e.perMonth - 300) < 1e-9);
  check("le coût d'un appel depuis les prix du catalogue", Math.abs(contract.costOfCall({ input: 0.15, output: 0.35 }, 1000, 1000) - 0.0005) < 1e-12);
  check("le plafond suggéré laisse respirer un mois normal, cinq au moins", contract.suggestedCap(0) === 5 && contract.suggestedCap(2.57) === 10 && contract.suggestedCap(58.5) === 120);
}

// ── 2. every module conforms ───────────────────────────────────────────────
console.log("\n── Les modules ──");
const providersDir = join(SCRIPTS, "ai", "providers");
const names = readdirSync(providersDir).filter((n) => existsSync(join(providersDir, n, "index.mjs"))).sort();
check("le module par défaut est livré", names.includes("openrouter"), names.join(", "));
for (const name of names) {
  const mod = await load(`ai/providers/${name}/index.mjs`);
  const problems = assertModule(mod, contract.MANAGEMENT);
  check(`${name} : conforme au contrat (verbes obligatoires, facultatifs, communs)`, problems.length === 0, problems.join(" | "));
  const m = mod.meta;
  check(`${name} : dit sa variable, l'entraînement refusé, la résidence, la source du coût, sa devise et son plafond`, typeof m.keyEnv === "string" && /^[A-Z][A-Z0-9_]*$/.test(m.keyEnv) && typeof m.training === "string" && m.training.length > 20 && typeof m.residency === "string" && m.residency.length > 5 && ["provider", "catalogue"].includes(m.costSource) && /^[A-Z]{3}$/.test(m.currency) && ["provider", "by-hand", "none"].includes(m.capped), JSON.stringify({ keyEnv: m.keyEnv, costSource: m.costSource, currency: m.currency, capped: m.capped }));
  check(`${name} : ce qu'il coûte, daté et sourcé`, costProblems(m.costs).length === 0, costProblems(m.costs).join(" | "));
  const sheet = join(providersDir, name, "SETUP.md");
  check(`${name} : sa fiche s'ouvre par « Before you start »`, existsSync(sheet) && prepareProblems(readFileSync(sheet, "utf8")).length === 0, existsSync(sheet) ? prepareProblems(readFileSync(sheet, "utf8")).join(" | ") : "no SETUP.md");
  for (const [verb, where] of Object.entries(m.unsupported ?? {})) {
    const [file, anchor] = String(where).split("#");
    const text = existsSync(join(ROOT, file)) ? readFileSync(join(ROOT, file), "utf8") : "";
    check(`${name} : « ${verb} » non pris en charge renvoie à une section qui existe (${where})`, Boolean(anchor) && text.includes(`{#${anchor}}`));
  }
  check(`${name} : les verbes que la façade porte sont dits non applicables`, ["inventory", "snapshot", "remove"].every((v) => (m.notApplicable ?? []).includes(v)) && COMMON_VERBS.filter((v) => !["inventory", "snapshot", "remove"].includes(v)).every((v) => typeof mod[v] === "function"));
}

// ── 3. the default module, its catalogue injected ─────────────────────────
console.log("\n── Le module par défaut, son catalogue injecté ──");
{
  const or = await load("ai/openrouter.mjs");
  const M = (id, e, s, ctx = 200000) => ({ id, nom: id, contexte: ctx, prixEntree: e, prixSortie: s, prixCacheLecture: 0, prixCacheEcriture: 0, gratuit: e === 0 && s === 0 });
  const remettre = or._injecterCatalogue([M("google/gemini-3-flash", 0.3e-6, 2.5e-6), M("anthropic/claude-haiku-5", 0.8e-6, 4e-6), M("anthropic/claude-sonnet-5.5", 3e-6, 15e-6), M("meta/libre:free", 0, 0, 64000)]);
  try {
    const mod = await load("ai/providers/openrouter/index.mjs");
    mod.configure({ projectDir: ROOT });
    const eco = await mod.models({ tier: "eco" });
    check("models par gamme : les familles préférées d'abord, les prix au million en dollars", eco[0]?.id === "anthropic/claude-haiku-5" && eco[0].prices.currency === "USD" && Math.abs(eco[0].prices.input - 0.8) < 1e-9, JSON.stringify(eco.map((m) => m.id)));
    check("... et rien pour les vecteurs : ce fournisseur n'en calcule pas ici", (await mod.models({ kind: "embedding" })).length === 0);
    const est = await mod.estimate({ profile: "chat", perDay: 50, tier: "quality" });
    check("estimate : le tableau en dollars, ses lignes, un plafond suggéré", est.currency === "USD" && est.lines.length >= 1 && est.lines[0].id === "anthropic/claude-sonnet-5.5" && est.suggestedCap >= 5 && est.tierLabel === "Qualité", JSON.stringify(est).slice(0, 300));
    const ep = mod.endpoint({});
    check("endpoint : le format OpenAI, le routage sans entraînement et le coût réel dans chaque réponse", ep.compat === "openai" && ep.extras.provider.data_collection === "deny" && ep.extras.usage.include === true && ep.keyEnv === "OPENROUTER_API_KEY" && ep.costSource === "provider");
  } finally {
    remettre();
  }
}

// ── 3b. the European module, its APIs in memory ──────────────────────────────
if (names.includes("scaleway")) {
  console.log("\n── Le module européen, ses API en mémoire ──");
  const { fakeScalewayAccount } = await load("../tests/fixtures/fake-scaleway-account.mjs");
  const AI_BASE = "https://ai.recette.test";
  const CAT_BASE = "https://catalogue.recette.test";
  const money = (perThousand) => ({ currency_code: "EUR", units: Math.floor(perThousand), nanos: Math.round((perThousand - Math.floor(perThousand)) * 1e9) });
  const product = (id, tokenType, perThousand, { mode = "realtime", tasks = ["chat"], eol = null } = {}) => ({ product: id, status: "general_availability", end_of_life_at: eol, locality: { region: "fr-par" }, price: { retail_price: money(perThousand) }, properties: { generative_apis: { consumption_mode: mode, token_type: tokenType, tasks } } });
  const PRODUCTS = [
    product("mistral-small-3.2-24b-instruct-2506", "input_token", 0.00015), product("mistral-small-3.2-24b-instruct-2506", "output_token", 0.00035),
    product("mistral-small-3.2-24b-instruct-2506", "input_token", 0.000075, { mode: "batch" }),
    product("gpt-oss-120b", "input_token", 0.00015), product("gpt-oss-120b", "output_token", 0.0006),
    product("mistral-medium-3.5-128b", "input_token", 0.0015), product("mistral-medium-3.5-128b", "output_token", 0.0075),
    product("qwen3-embedding-8b", "input_token", 0.0001, { tasks: ["embeddings"] }),
    product("glm-5.2", "input_token", 0.0002), product("glm-5.2", "output_token", 0.0004),
  ];
  const served = ["mistral-small-3.2-24b-instruct-2506", "gpt-oss-120b", "mistral-medium-3.5-128b", "qwen3-embedding-8b"];
  let seenBearer = null;
  const passthrough = async (url, init = {}) => {
    const u = new URL(String(url));
    if (String(url).startsWith(CAT_BASE)) return new Response(JSON.stringify({ products: PRODUCTS, total_count: PRODUCTS.length }), { status: 200, headers: { "content-type": "application/json" } });
    if (String(url).startsWith(AI_BASE) && u.pathname === "/v1/models") {
      seenBearer = new Headers(init.headers ?? {}).get("authorization");
      return new Response(JSON.stringify({ object: "list", data: served.map((id) => ({ id, object: "model" })) }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };
  const account = fakeScalewayAccount({ passthrough });
  const mod = await load("ai/providers/scaleway/index.mjs");
  const credential = () => ({ accessKeyId: account.callerKey.accessKeyId, secretKey: account.callerKey.secretAccessKey });
  mod.configure({ credential, options: { aiBase: AI_BASE, catalogueBase: CAT_BASE, retryDelays: [0] }, fetchImpl: account.fetch });

  const chat = await mod.models({ kind: "chat" });
  const small = chat.find((m) => m.id === "mistral-small-3.2-24b-instruct-2506");
  check("models : les prix du catalogue au million (temps réel, jamais le lot), en euros, à Paris", small && Math.abs(small.prices.input - 0.15) < 1e-9 && Math.abs(small.prices.output - 0.35) < 1e-9 && small.prices.currency === "EUR" && small.eu === true, JSON.stringify(small));
  check("... seulement les modèles que la clé du compte peut appeler (la liste lue chez le fournisseur)", !chat.some((m) => m.id === "glm-5.2") && seenBearer === `Bearer ${account.callerKey.secretAccessKey}`, JSON.stringify(chat.map((m) => m.id)));
  const emb = await mod.models({ kind: "embedding" });
  check("... et le modèle des vecteurs, à part, avec ses dimensions réglables", emb.length === 1 && emb[0].id === "qwen3-embedding-8b" && emb[0].dims?.max === 4096 && mod.meta.defaults.embedding.dims === 1024);
  const eco = await mod.models({ kind: "chat", tier: "eco" });
  const qual = await mod.models({ kind: "chat", tier: "quality" });
  check("les gammes : le modèle par défaut décidé le 22/11/2026 en tête de chacune", eco[0]?.id === "mistral-small-3.2-24b-instruct-2506" && qual[0]?.id === "mistral-medium-3.5-128b", JSON.stringify([eco.map((m) => m.id), qual.map((m) => m.id)]));
  const est = await mod.estimate({ profile: "chat", perDay: 50, tier: "eco" });
  const expected = contract.estimateOf({ input: 0.15, output: 0.35 }, contract.PROFILES.chat, 50).perMonth;
  check("estimate : en euros, le calcul du contrat, un plafond suggéré", est.currency === "EUR" && Math.abs(est.lines[0].perMonthNum - expected) < 1e-9 && est.suggestedCap === contract.suggestedCap(Math.max(...est.lines.map((l) => l.perMonthNum))), JSON.stringify(est).slice(0, 300));
  const free = await mod.estimate({ profile: "chat", perDay: 50, tier: "free" });
  check("... et pas de gamme gratuite : aucune ligne, la raison dite", free.lines.length === 0 && /no free model/.test(free.note));

  const dir = mkdtempSync(join(tmpdir(), "hv-ai-scw-"));
  if (harness === "hypervibe-enterprise-admin") {
    // The administrator is never in the project's folder: the site's key goes to the project's space
    // of the organisation's vault and to its site, named by the folder handed to the module
    // (scripts/ai/write-key.mjs of this harness), and a process's key has no place (no agent).
    const wk = await load("ai/write-key.mjs");
    const seen = [];
    wk.useSpawnForRecette((cmd, args, opts) => {
      seen.push({ script: String(args[0]).replace(/\\/g, "/").split("/").slice(-2).join("/"), args: args.slice(1), input: String(opts?.input ?? "") });
      return { status: 0, stdout: "ok\n", stderr: "" };
    });
    try {
      let refused = null;
      try {
        await mod.createKey("monsite", { cap: 5, holder: "site", name: "monsite", dir, models: ["mistral-small-3.2-24b-instruct-2506"] });
      } catch (e) {
        refused = e;
      }
      check("administrateur : un dossier qui ne nomme aucun projet de l'organisation, rien d'écrit, la clé reprise aussitôt chez Scaleway", refused?.written === false && seen.length === 0 && account.keys.size === 1, refused?.message);
      wk.writeTarget(dir, { project: "monsite", repo: "acme/monsite" });
      const k = await mod.createKey("monsite", { cap: 5, holder: "site", name: "monsite", dir, models: ["mistral-small-3.2-24b-instruct-2506"] });
      const made = account.keys.get(k.id);
      const vault = seen.find((s) => s.script === "vault/org.mjs");
      const push = seen.find((s) => s.script === "scripts/push-env-vars.mjs");
      check("... nommé : la clé rangée dans l'espace du projet au coffre de l'organisation, sous la variable neutre, sur l'entrée standard", Boolean(made && vault) && vault.args.join(" ") === "put-secret Projet - monsite AI_API_KEY --stdin" && JSON.parse(vault.input).fields[0].value === made.secret_key, JSON.stringify(seen.map((s) => [s.script, s.args])));
      check("... puis écrite sur le site du dépôt lu à la forge, production et préversions, sur l'entrée standard, jamais en argument", Boolean(push) && push.args.join(" ") === "--repo=acme/monsite --target=production,preview --stdin" && push.input === `AI_API_KEY=${made.secret_key}\n` && !seen.some((s) => s.args.join(" ").includes(made.secret_key)), JSON.stringify(push?.args));
      check("... la réponse ne porte jamais la valeur, le journal dit l'espace et le site, le plafond à poser à la main", !JSON.stringify(k).includes(made.secret_key) && k.journal.some((l) => /Projet - monsite/.test(l)) && k.journal.some((l) => /\[host\] AI_API_KEY written/.test(l)) && k.capped === "by-hand" && k.capSteps.length === 3, JSON.stringify(k.journal));
      let agent = null;
      try {
        await mod.createKey("monsite", { cap: 5, holder: "veilleur", name: "veilleur-agent", dir });
      } catch (e) {
        agent = e;
      }
      check("... la clé d'un agent n'a pas de place dans une organisation (pas d'agent) : refusée, reprise aussitôt", agent?.written === false && account.keys.size === 2, agent?.message);
      wk.useSpawnForRecette(() => ({ status: 4, stdout: "", stderr: "space not found\n" }));
      let nospace = null;
      try {
        await mod.createKey("monsite", { cap: 5, holder: "site", name: "monsite", dir });
      } catch (e) {
        nospace = e;
      }
      check("... un espace du projet introuvable au coffre : rien sur le site, la clé reprise aussitôt", nospace?.written === false && account.keys.size === 2, nospace?.message);
      await mod.revokeKey(k.id);
    } finally {
      wk.useSpawnForRecette(null);
      rmSync(dir, { recursive: true, force: true });
    }
  } else if (harness === "hypervibe-enterprise-collab") {
    // A collaborator's machine never writes an AI key: even reached (the account's key handed in by
    // a mistake), its write-key.mjs refuses and the module takes the key back.
    try {
      let refused = null;
      try {
        await mod.createKey("monsite", { cap: 5, holder: "site", name: "monsite", dir });
      } catch (e) {
        refused = e;
      }
      check("collaborateur : une clé jamais écrite sur ce poste, reprise aussitôt chez Scaleway", refused?.written === false && !existsSync(join(dir, ".env")) && account.keys.size === 1, refused?.message);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } else try {
    writeFileSync(join(dir, ".env"), "AGENT_DAILY_BUDGET=1\n");
    const k = await mod.createKey("monsite", { cap: 5, holder: "veilleur", name: "veilleur-agent", dir, models: ["mistral-small-3.2-24b-instruct-2506"] });
    const env = readFileSync(join(dir, ".env"), "utf8");
    const app = [...account.applications.values()].find((a) => a.name === "hypervibe-monsite-veilleur-ia");
    const scope = [...account.projects.values()].find((p) => p.name === "hypervibe-monsite");
    const policy = [...account.policies.values()].find((p) => p.application_id === app?.id);
    check("createKey : une application à elle, une politique qui ne donne que l'accès aux modèles, sur le seul Project du projet", app && scope && policy && JSON.stringify(policy.rules) === JSON.stringify([{ permission_set_names: ["GenerativeApisModelAccess"], project_ids: [scope.id] }]), JSON.stringify(policy?.rules));
    const made = account.keys.get(k.id);
    check("... sa clé, écrite dans le dossier de l'agent sous la variable neutre, jamais rendue", made && env.includes(`AI_API_KEY=${made.secret_key}`) && env.includes("AGENT_DAILY_BUDGET=1") && !JSON.stringify(k).includes(made.secret_key), JSON.stringify(k));
    check("... plafonnée à la main : la procédure et ses étapes, en euros, pour les modèles du projet", k.capped === "by-hand" && k.currency === "EUR" && /SETUP\.md#cap$/.test(k.procedure) && k.capSteps.length === 3 && /mistral-small/.test(k.capSteps[1]) && /5 EUR/.test(k.capSteps[2]));
    const ep = await mod.endpoint({ project: "monsite" });
    check("endpoint : l'adresse du Project du projet, sans champ ajouté, le coût calculé depuis le catalogue", ep.baseUrl === `${AI_BASE}/${scope.id}/v1` && JSON.stringify(ep.extras) === "{}" && ep.keyEnv === "AI_API_KEY" && ep.costSource === "catalogue" && ep.currency === "EUR");
    const listed = await mod.listKeys("monsite");
    check("listKeys : la clé du projet, par son identifiant", listed.length === 1 && listed[0].id === k.id && listed[0].name === "hypervibe-monsite-veilleur-ia");
    const again = await mod.createKey("monsite", { cap: 5, holder: "veilleur", name: "veilleur-agent", dir });
    check("... refaite, la même application et la même politique (rien en double)", [...account.applications.values()].filter((a) => a.name === "hypervibe-monsite-veilleur-ia").length === 1 && [...account.policies.values()].filter((p) => p.name === "hypervibe-monsite-veilleur-ia").length === 1 && account.keys.has(again.id));
    await mod.revokeKey(k.id);
    const r = await mod.revokeKey(again.id);
    check("revokeKey : la clé, puis l'application et sa politique une fois sans clé", !account.keys.has(again.id) && ![...account.applications.values()].some((a) => a.name === "hypervibe-monsite-veilleur-ia") && ![...account.policies.values()].some((p) => p.name === "hypervibe-monsite-veilleur-ia") && r.removed.length === 2, JSON.stringify(r));
    let absent = null;
    try {
      await mod.revokeKey(again.id);
    } catch (e) {
      absent = e;
    }
    check("... une clé déjà partie : « absente » (4), après une lecture qui a réussi", absent?.code === 4);
    account.callerRights = ["projects"];
    let refused = null;
    try {
      mod.configure({ credential, options: { aiBase: AI_BASE, catalogueBase: CAT_BASE, retryDelays: [0] }, fetchImpl: account.fetch });
      await mod.createKey("monsite", { cap: 5, holder: "autre", name: "autre-agent", dir });
    } catch (e) {
      refused = e;
    }
    check("une clé du compte sans les droits : « non pris en charge » (6), la section des droits", refused?.code === 6 && refused?.reason === "rights" && /SETUP\.md#rights$/.test(refused?.procedure ?? ""), `${refused?.code} ${refused?.message}`);
    const sub = await mod.subprocessor();
    check("subprocessor : l'entrée du registre écrite par le module, résidente dans l'UE, avec ses signes", sub.key === "scaleway-generative-apis" && sub.entry.isEUResident === true && sub.signs.env.includes("AI_API_KEY"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // The brick, written by the facade with what the module says (rule 6: the prices, dated). Only where
  // this harness writes a project's code (the administrator's does not: it ships no brick).
  if (!existsSync(join(ROOT, "templates", "ai", "ai.ts"))) console.log("(ce harnais n'écrit pas de code de projet : pas de brique)");
  else {
    const { renderBrick } = await load("ai/ai.mjs");
    account.callerRights = ["iam", "projects"];
    mod.configure({ credential, options: { aiBase: AI_BASE, catalogueBase: CAT_BASE, retryDelays: [0] }, fetchImpl: account.fetch });
    const brick = await renderBrick(mod, { template: "site", app: "monsite", project: "monsite", models: ["mistral-small-3.2-24b-instruct-2506"] });
    check("la brique du site : l'adresse du Project, la variable neutre, l'euro, et les prix du modèle datés", brick.includes(`const API = "${AI_BASE}/`) && brick.includes("env.AI_API_KEY") && brick.includes('const DEVISE = "EUR"') && /"mistral-small-3\.2-24b-instruct-2506": \{\s*"entree": 0\.15,\s*"sortie": 0\.35/.test(brick) && !/__AI_[A-Z_]+__/.test(brick));
    const or = await load("ai/providers/openrouter/index.mjs");
    or.configure({ projectDir: ROOT });
    const brickOr = await renderBrick(or, { template: "site", app: "monsite", project: "monsite" });
    check("... chez le fournisseur par défaut : le routage sans entraînement, le coût rapporté (PRIX null), sa variable de toujours", brickOr.includes('"data_collection":"deny"') && brickOr.includes("= null;") && brickOr.includes("env.OPENROUTER_API_KEY") && brickOr.includes('"X-Title":"monsite"') && !/__AI_[A-Z_]+__/.test(brickOr));

    // The field of the token ceiling and the temperature: the format's first version for whoever says
    // nothing, what the provider's models take otherwise (seen on a real account, 25/12/2026: a
    // recent model answers 400 to `max_tokens` and to a temperature).
    const bodyOf = (text) => {
      const fields = /const CHAMP_JETONS = "([a-z_]+)";/.exec(text)?.[1];
      const temperature = /const TEMPERATURE_ACCEPTEE = (true|false);/.exec(text)?.[1];
      return `${fields} ${temperature}`;
    };
    check("... la borne de la réponse et la température : celles de toujours chez les deux fournisseurs livrés", bodyOf(brick) === "max_tokens true" && bodyOf(brickOr) === "max_tokens true", `${bodyOf(brick)} / ${bodyOf(brickOr)}`);
    const recent = (request) => ({ ...or, endpoint: (o) => ({ ...or.endpoint(o), request }) });
    const brickRecent = await renderBrick(recent({ maxTokens: "max_completion_tokens", temperature: false }), { app: "monsite", project: "monsite" });
    check("... un fournisseur dont les modèles les refusent : son champ à lui, et aucune température envoyée", bodyOf(brickRecent) === "max_completion_tokens false" && brickRecent.includes("[CHAMP_JETONS]: maxTokens") && !/^\s+(?:max_tokens|temperature):/m.test(brickRecent), bodyOf(brickRecent));

    // A streamed answer (seen on a real account, 25/12/2026): a chunk that carries no text (the first
    // message, a wait, the final count) must not stop the conversation. `pull` is only called again
    // when it gave something.
    const js = stripTypeScriptTypes(brickRecent, { mode: "strip" })
      .replace(/^import .*$/gm, "")
      .replace("// __MODELES__", 'essai: { modele: "m", maxTokens: 10 },');
    const flux = mkdtempSync(join(tmpdir(), "ai-flux-"));
    try {
      writeFileSync(join(flux, "brique.mjs"), `export const lignes = [];\nconst db = { insert: () => ({ values: async (v) => { lignes.push(v); } }) };\nconst aiUsage = {};\nconst env = {};\n${js}`);
      const { diffuserIA, lignes } = await import(pathToFileURL(join(flux, "brique.mjs")).href);
      const ev = (o) => `data: ${JSON.stringify(o)}\n\n`;
      const mot = (content) => ev({ choices: [{ delta: { content } }] });
      const fin = [ev({ choices: [{ delta: {}, finish_reason: "stop" }] }), ev({ choices: [], usage: { cost: 0.001, prompt_tokens: 5, completion_tokens: 2 } }), "data: [DONE]\n\n"];
      const attente = ": PROCESSING\n\n";
      const cas = {
        "un premier message vide": [mot(""), mot("Pa"), mot("ris"), ...fin],
        "des attentes avant le premier mot": [attente, attente, attente, mot("Paris"), ...fin],
        "une ligne coupée entre trois paquets": ['data: {"choices":[{"del', 'ta":{"content":"Pa', 'ris"}}]}\n\n', ...fin],
        "une dernière ligne sans retour à la ligne": [mot("Paris"), fin[0], fin[1].trimEnd()],
      };
      const avant = globalThis.fetch;
      try {
        for (const [nom, paquets] of Object.entries(cas)) {
          globalThis.fetch = async () => new Response(new ReadableStream({ async start(c) {
            for (const p of paquets) { await new Promise((r) => setTimeout(r, 2)); c.enqueue(new TextEncoder().encode(p)); }
            c.close();
          } }));
          lignes.length = 0;
          const lecteur = (await diffuserIA({ usage: "essai", messages: [] })).getReader();
          let lu = "";
          const lire = async () => { for (;;) { const { done, value } = await lecteur.read(); if (done) return "fini"; lu += new TextDecoder().decode(value); } };
          let minuteur;
          const issue = await Promise.race([lire(), new Promise((r) => { minuteur = setTimeout(() => r("bloqué"), 3000); })]);
          clearTimeout(minuteur);
          check(`une réponse diffusée va jusqu'au bout et son coût est noté : ${nom}`, issue === "fini" && lu === "Paris" && lignes.length === 1 && lignes[0].tokensSortie === 2 && lignes[0].coutMicroUsd === 1000, `${issue} « ${lu} » ${JSON.stringify(lignes)}`);
        }
      } finally {
        globalThis.fetch = avant;
      }
    } finally {
      rmSync(flux, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    }

    let unknownField = null;
    try {
      await renderBrick(recent({ maxTokens: "max_output" }), { app: "monsite", project: "monsite" });
    } catch (e) {
      unknownField = e.message;
    }
    check("... un champ que le format ne connaît pas : refusé, rien n'est écrit", /unknown field/.test(unknownField ?? ""), unknownField);

    // Without the account's key (an organisation's collaborator holds none), the brick is written with
    // the address the administrator handed down with the project's key, never with one of another host
    // (30/11/2026); with the key, the module's own address wins.
    const { EXIT, ProviderError } = await load("stack/contract.mjs");
    const noKey = () => {
      throw new ProviderError(EXIT.NOT_CONFIGURED, "no key on this machine");
    };
    mod.configure({ credential: noKey, options: { aiBase: AI_BASE, catalogueBase: CAT_BASE, retryDelays: [0] }, fetchImpl: account.fetch });
    let none = null;
    try {
      await renderBrick(mod, { template: "site", app: "monsite", project: "monsite", models: ["mistral-small-3.2-24b-instruct-2506"] });
    } catch (e) {
      none = e;
    }
    check("sans la clé du compte et sans adresse remise : la brique n'est pas écrite (le refus du module)", none?.code === EXIT.NOT_CONFIGURED, none?.message);
    const handed = "https://api.scaleway.ai/11111111-2222-4333-8444-555555555555/v1";
    const brickHanded = await renderBrick(mod, { template: "site", app: "monsite", project: "monsite", models: ["mistral-small-3.2-24b-instruct-2506"], baseUrl: handed });
    check("... avec l'adresse que l'administrateur a remise : la brique s'écrit, l'adresse, la variable neutre, l'euro, les prix du catalogue datés", brickHanded.includes(`const API = "${handed}"`) && brickHanded.includes("env.AI_API_KEY") && brickHanded.includes('const DEVISE = "EUR"') && /"entree": 0\.15/.test(brickHanded) && !/__AI_[A-Z_]+__/.test(brickHanded));
    for (const bad of ["http://api.scaleway.ai/p/v1", "https://evil.example/v1", "https://api.scaleway.ai/p/v1?x=1", "pas une adresse"]) {
      let r = null;
      try {
        await renderBrick(mod, { template: "site", app: "monsite", project: "monsite", baseUrl: bad });
      } catch (e) {
        r = e;
      }
      check(`... une adresse qui n'est pas du fournisseur en https est refusée : ${bad}`, r?.code === EXIT.ERROR && /--base-url/.test(r.message), r?.message);
    }
    mod.configure({ credential, options: { aiBase: AI_BASE, catalogueBase: CAT_BASE, retryDelays: [0] }, fetchImpl: account.fetch });
    const ownWins = await renderBrick(mod, { template: "site", app: "monsite", project: "monsite", models: ["mistral-small-3.2-24b-instruct-2506"], baseUrl: handed });
    check("... avec la clé du compte, l'adresse du module l'emporte sur une adresse remise", ownWins.includes(`const API = "${AI_BASE}/`) && !ownWins.includes(handed));
  }
}

// ── 4. the facade, its boundaries played ───────────────────────────────────
console.log("\n── La façade, ses frontières jouées ──");
const WORK = mkdtempSync(join(tmpdir(), "hv-ai-contract-"));
const FAKE = pathToFileURL(join(SCRIPTS, "..", "tests", "fixtures", "fake-ai-boundary.mjs")).href;
// Assembled here: a fake key written as it is in a file would look like a real one.
const KEY = ["sk", "or", "v1", `recette${"0123456789abcdef".repeat(2)}`].join("-");
let turn = 0;
function play(script, args, { code = 0, cwd = WORK, env = {} } = {}) {
  turn += 1;
  const journal = join(WORK, `journal-${turn}.jsonl`);
  writeFileSync(journal, "");
  const r = spawnSync(process.execPath, ["--import", FAKE, script, ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, HV_AI_JOURNAL: journal, HV_AI_VAULT_CODE: String(code), HV_AI_KEY: KEY, HYPERVIBE_STACK_AI: "openrouter", ...env },
  });
  let out = null;
  try {
    out = JSON.parse(r.stdout);
  } catch {
    out = null;
  }
  const calls = readFileSync(journal, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { status: r.status, out, raw: `${r.stdout ?? ""}${r.stderr ?? ""}`, calls };
}
const FACADE = join(SCRIPTS, "ai", "ai.mjs");
const SETUP = join(SCRIPTS, "ai", "ai-setup.mjs");
const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : "");
const shown = (r) => `${r.status} ${JSON.stringify(r.out ?? r.raw.slice(0, 300))}`;
const outside = (r) => r.calls.map((c) => (c.vault ? `vault ${c.vault.join(" ")}` : c.push ? `push ${c.push.join(" ")}` : c.fetch ? `${c.method} ${c.fetch}` : "other"));
try {
  if (harness !== "hypervibe-enterprise-collab") {
    // The witness: the same key, for an agent's folder, by the facade and by the key script itself.
    const byFacade = join(WORK, "par-la-facade");
    const bySetup = join(WORK, "par-le-script");
    for (const d of [byFacade, bySetup]) {
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, ".env"), "AGENT_DAILY_BUDGET_USD=5\n");
    }
    const f = play(FACADE, ["create-key", "--name", "veilleur-agent", "--cap", "5", "--holder", "veilleur", "--project-dir", byFacade], { cwd: byFacade });
    const s = play(SETUP, ["cle", "--nom", "veilleur-agent", "--plafond", "5", "--projet", bySetup, "--local"], { cwd: bySetup });
    check("projet témoin : la clé d'un agent, par la façade, est écrite comme le script l'a toujours écrite (même fichier, même variable)", f.status === 0 && f.out?.ok === true && read(join(byFacade, ".env")) === read(join(bySetup, ".env")) && read(join(byFacade, ".env")).includes(`OPENROUTER_API_KEY=${KEY}`) && read(join(byFacade, ".gitignore")) === read(join(bySetup, ".gitignore")), shown(f));
    check("... avec les mêmes appels au dehors (le coffre, le fournisseur), et rien chez un hébergeur", JSON.stringify(outside(f)) === JSON.stringify(outside(s)) && !f.calls.some((c) => c.push), JSON.stringify([outside(f), outside(s)]));
    check("... la réponse dit l'identifiant, le plafond tenu par le fournisseur et la variable, jamais la valeur", f.out?.id === "hash-de-recette" && f.out?.capped === "provider" && f.out?.currency === "USD" && f.out?.env?.join(",") === "OPENROUTER_API_KEY" && !f.raw.includes(KEY), shown(f));

    const site = join(WORK, "site");
    mkdirSync(site, { recursive: true });
    const p = play(FACADE, ["create-key", "--name", "site", "--cap", "10", "--project-dir", site], { cwd: site });
    const push = p.calls.find((c) => c.push);
    check("la clé du site part par la poussée, sur son entrée standard, depuis le dossier du projet", p.status === 0 && push && push.push.join(" ") === "--stdin" && push.input === true && String(push.cwd) === site, shown(p));

    const manif = join(WORK, "depot");
    mkdirSync(join(manif, ".hypervibe"), { recursive: true });
    writeFileSync(join(manif, ".hypervibe", "resources.json"), JSON.stringify({ version: 1, resources: [] }));
    const rec = play(FACADE, ["create-key", "--name", "depot-agent", "--cap", "5", "--holder", "agent", "--project-dir", join(manif), "--record-in", manif], { cwd: manif });
    const entries = JSON.parse(read(join(manif, ".hypervibe", "resources.json"))).resources;
    check("--record-in : la clé entre au manifeste du dépôt, son identifiant, son fournisseur et qui la tient, jamais sa valeur", rec.status === 0 && rec.out?.recorded === true && entries.some((e) => e.kind === "ai-key" && e.name === "depot-agent" && e.provider === "openrouter" && e.hash === "hash-de-recette" && e.holder === "agent") && !read(join(manif, ".hypervibe", "resources.json")).includes(KEY), shown(rec));
    const inv = play(FACADE, ["inventory", "--project-dir", manif], { cwd: manif });
    check("inventory lit les clés du manifeste", inv.status === 0 && inv.out?.keys?.[0]?.provider === "openrouter" && inv.out.keys[0].id === "hash-de-recette", shown(inv));

    for (const [code, reason] of [[4, "key-absent"], [2, "vault-locked"], [1, "vault-unreadable"]]) {
      const r = play(FACADE, ["create-key", "--name", "x", "--cap", "5", "--holder", "agent", "--project-dir", site], { code, cwd: site });
      check(`le coffre répond ${code} : la façade sort en 2 avec « ${reason} », rien de créé`, r.status === 2 && r.out?.reason === reason && !r.calls.some((c) => c.fetch), shown(r));
    }
    const rv = play(FACADE, ["revoke", "--id", "hash-de-recette", "--provider", "openrouter"], { cwd: site });
    check("revoke : la clé nommée par son identifiant, chez le fournisseur nommé, par le script de toujours", rv.status === 0 && rv.out?.revoked === true && rv.calls.some((c) => c.method === "DELETE" && /\/keys\/hash-de-recette$/.test(c.fetch)), shown(rv));
  } else {
    const r = play(FACADE, ["create-key", "--name", "x", "--cap", "5", "--holder", "agent"], {});
    check("dans le harnais du collaborateur, la façade garde le refus du script (7, geste de l'administrateur)", r.status === 7 && r.out?.reason === "admin-gesture" && r.calls.length === 0, shown(r));
  }
  const bad = play(FACADE, ["create-key", "--name", "x", "--cap", "0"], {});
  check("une clé sans plafond est refusée avant tout appel", bad.status === 1 && bad.calls.length === 0, shown(bad));
} finally {
  rmSync(WORK, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}

console.log(`\n${checks - failures}/${checks} checks`);
process.exit(failures ? 1 : 0);
