#!/usr/bin/env node
// test-stack-readiness.mjs - /start-hypervibe-code as an orchestrator (decision of the author, 19/11/2026).
//
// What it holds:
//   - one command says what a stack takes BEFORE anything is asked (readiness.mjs plan), read in
//     the modules and in the "Before you start" section of their sheets, for both stacks;
//   - every sheet of every stack opens the same way (`{#prepare}`: account, payment, a dated and
//     sourced cost, time), and every procedure a module's key points at exists in its sheet;
//   - one command says where the stack stands, capability by capability (readiness.mjs check): a
//     closed vault stops everything; a key present is never "ready" while a right it needs is
//     missing; a key several capabilities share is ONE key to make or to complete; a forge where
//     no automation can run blocks a stack whose host deploys only through one, and only that one;
//   - the rights of an account's key are read at the provider (scaleway-rights.mjs), never
//     supposed: named sets, their scope, a person's key said unreadable;
//   - /start-hypervibe-code names no provider, runs nothing on Node before Node is installed, and is short.
// Files and fakes only: no vault, no network, no provider's tool.
//
//   node --import ./tests/_no-real-vault.mjs tests/test-stack-readiness.mjs

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = join(ROOT, "scripts");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${!ok && detail ? ` (${String(detail).slice(0, 700)})` : ""}`);
}

const { EXIT, costProblems, prepareProblems, sectionOf } = await load("stack/contract.mjs");
const { PRESETS, applyPreset } = await load("stack/preset.mjs");
const readiness = await load("stack/readiness.mjs");
const { CAPABILITIES } = await load("stack/contract.mjs");

const WORK = mkdtempSync(join(tmpdir(), "hv-readiness-"));
const savedHome = process.env.HYPERVIBE_STACK_HOME;
const homeOf = (name, manifest) => {
  const home = join(WORK, name);
  mkdirSync(join(home, ".hypervibe"), { recursive: true });
  if (manifest) writeFileSync(join(home, ".hypervibe", "stack.json"), JSON.stringify(manifest, null, 2), "utf8");
  return home;
};

try {
  // ── 1. the sheets: the same opening for every module of every stack ─────────
  console.log("\n── Les fiches : la même ouverture pour chaque module des piles ──");
  const entry = (v) => (typeof v === "string" ? { provider: v } : v);
  const modules = new Map();
  for (const [capability, spec] of Object.entries(CAPABILITIES)) if (spec.fallback) modules.set(`${capability}/${spec.fallback}`, {});
  for (const preset of Object.values(PRESETS)) for (const [capability, wanted] of Object.entries(preset.modules)) modules.set(`${capability}/${entry(wanted).provider}`, entry(wanted));
  for (const name of readdirSync(join(SCRIPTS, "email", "providers"))) modules.set(`email/${name}`, {});
  for (const [key, options] of modules) {
    const [capability, provider] = key.split("/");
    const sheetFile = join(SCRIPTS, capability, "providers", provider, "SETUP.md");
    const sheet = existsSync(sheetFile) ? readFileSync(sheetFile, "utf8") : "";
    const problems = prepareProblems(sheet);
    check(`${key} : sa fiche dit ce qu'il faut préparer (compte, paiement, coût daté et sourcé, durée)`, problems.length === 0, problems.join("; "));
    const mod = await load(`${capability}/providers/${provider}/index.mjs`);
    if (Array.isArray(mod.meta?.presets) && typeof mod.configure === "function") mod.configure({ credential: null, options, source: "recette" });
    let needs = {};
    try {
      needs = typeof mod.requirements === "function" ? (await mod.requirements({})) ?? {} : {};
    } catch {
      needs = {};
    }
    // What it costs lives in ONE place per module (meta.costs), dated and sourced, and the sheet's
    // "Before you start" says the same day and the same page: the stack's list and the
    // configurator read the same figures (decided on 19/11/2026).
    const costs = mod.meta?.costs ?? null;
    const costLine = sectionOf(sheet, "prepare").split(/\r?\n/).find((l) => l.startsWith("- **Cost**")) ?? "";
    // A module that has another one do its work (the dns module `registrar`) has no price of its own:
    // its sheet says so, and where the registrar's price is read (20/11/2026).
    if (mod.meta?.delegates) {
      check(`${key} : il délègue (${mod.meta.delegates}), sans prix à lui, et sa fiche dit que rien ne s'ajoute au prix du domaine`, costs === null && /nothing beyond the domain itself/.test(costLine) && /to read again on https:\/\//.test(costLine), costLine.slice(0, 160));
      continue;
    }
    check(`${key} : ce qu'il coûte est déclaré dans le module (meta.costs), daté et sourcé`, costProblems(costs).length === 0, costProblems(costs).join("; "));
    check(`${key} : ... et sa fiche dit le même jour et la même page`, Boolean(costs) && costLine.includes(`checked ${costs.checked}, ${costs.source}`), `${costs?.checked} ${costs?.source} / ${costLine.slice(0, 160)}`);
    for (const s of needs.secrets ?? []) {
      if (typeof s.procedure !== "string") continue;
      const [file, anchor] = s.procedure.split("#");
      const target = existsSync(join(ROOT, file)) ? readFileSync(join(ROOT, file), "utf8") : "";
      check(`${key} : la procédure de sa clé (${s.procedure}) existe`, Boolean(anchor) && target.includes(`{#${anchor}}`));
      if (Array.isArray(s.rights) && anchor === "rights") {
        const said = sectionOf(target, "rights");
        check(`${key} : sa section {#rights} nomme chaque droit que sa clé déclare`, s.rights.every((r) => said.includes(r)), s.rights.filter((r) => !said.includes(r)).join(", "));
      }
    }
  }
  check("prepareProblems refuse une fiche sans section, et un coût sans date ni page", prepareProblems("# Sheet\n").length === 1 && prepareProblems("## Before {#prepare}\n\n- **Account**: a\n- **Payment**: b\n- **Cost**: free\n- **Time**: c\n").length === 1 && prepareProblems("## Before {#prepare}\n\n- **Account**: a\n- **Payment**: b\n- **Cost** (checked 2026-01-02, https://example.org/pricing): free\n- **Time**: c\n").length === 0);

  // ── 2. plan: what to prepare, for both stacks, from files only ──────────────
  console.log("\n── plan : ce qu'il faut préparer, lu dans les modules et leurs fiches ──");
  process.env.HYPERVIBE_STACK_HOME = homeOf("perf", null);
  const perf = await readiness.plan({ projectDir: null });
  check("pile par défaut : reconnue, chaque capacité avec son module et sa section « à préparer »", perf.stack?.id === "perf" && perf.capabilities.filter((c) => c.provider).every((c) => c.prepare.length > 100) && perf.unresolved.length === 0, JSON.stringify({ stack: perf.stack, unresolved: perf.unresolved }));
  const perfKeys = perf.keys.map((k) => `${k.item}:${[...k.serves].sort().join("+")}`);
  check("pile par défaut : UNE clé de compte pour la zone, le stockage et l'horloge, page préremplie, et aucune clé à faire pour ce qui se connecte par sa ligne de commande", perf.keys.some((k) => [...k.serves].sort().join("+") === "clock+dns+storage" && k.prefilled === true && k.rights.length >= 13) && perf.keys.every((k) => !k.serves.includes("host") && !k.serves.includes("forge")), perfKeys.join(" | "));
  check("pile par défaut : le service d'e-mail se choisit à son tour, ses candidats listés", perf.capabilities.find((c) => c.capability === "email")?.candidates?.length >= 2);

  const euroManifest = applyPreset({}, "euro").manifest;
  process.env.HYPERVIBE_STACK_HOME = homeOf("euro", euroManifest);
  const euro = await readiness.plan({ projectDir: null });
  const shared = euro.keys.find((k) => k.serves.includes("host") && k.serves.includes("db"));
  check("pile européenne : reconnue, et son service d'e-mail est celui de la pile (aucun candidat proposé)", euro.stack?.id === "euro" && Boolean(euro.capabilities.find((c) => c.capability === "email")?.provider) && !euro.capabilities.find((c) => c.capability === "email")?.candidates, JSON.stringify(euro.stack));
  check("pile européenne : UNE clé pour le site, la base, le stockage et l'horloge, avec TOUS leurs droits d'un coup", Boolean(shared) && ["host", "db", "storage", "clock"].every((c) => shared.serves.includes(c)) && ["ContainersFullAccess", "ContainerRegistryFullAccess", "SecretManagerFullAccess", "ServerlessSQLDatabaseFullAccess", "ObjectStorageFullAccess", "ObjectStorageBucketPolicyFullAccess", "ServerlessJobsFullAccess", "ProjectManager", "IAMManager"].every((r) => shared.rights.includes(r)), JSON.stringify(shared));
  const euroDns = euro.capabilities.find((c) => c.capability === "dns");
  check("pile européenne : plus d'hôte de zone (décision du 20/11/2026) : le DNS reste au registrar du domaine, aucune clé à faire pour lui au /start-hypervibe-code", euroDns?.provider === "registrar" && euroDns.keys.length === 0 && !euro.keys.some((k) => k.serves.includes("dns")), JSON.stringify({ dns: euroDns?.provider, keys: euro.keys.map((k) => k.item) }));
  check("... la clé de l'hôte de zone de la pile par défaut n'y est plus demandée du tout (ni sa ligne d'IA, qui n'avait rien à y faire)", !euro.keys.some((k) => k.item === "CLOUDFLARE") && !euro.keys.some((k) => (k.rights ?? []).some((r) => /Workers AI/.test(r))), euro.keys.map((k) => k.item).join(", "));
  check("... et « à préparer » le dit : rien ne bouge, rien à payer, le site sur www, la clé du registrar au moment du domaine", /No routing of addresses|nothing beyond the domain itself/.test(euroDns?.prepare ?? "") && /At `\/add-domain`/.test(euroDns?.prepare ?? ""));
  const euroHost = euro.capabilities.find((c) => c.capability === "host");
  check("pile européenne : le coût et la durée du premier déploiement sont dits AVANT (section « à préparer » de l'hébergeur et de la base)", /3 to 8 minutes/.test(euroHost?.prepare ?? "") && /measured on a minimal Next\.js site/.test(euroHost?.prepare ?? "") && /about 0\.01 EUR excl\. VAT/.test(euroHost?.prepare ?? "") && /never by a push/.test(euroHost?.prepare ?? "") && /no free plan/i.test(euro.capabilities.find((c) => c.capability === "db")?.prepare ?? "") && /100 EUR a month/.test(euro.capabilities.find((c) => c.capability === "db")?.prepare ?? ""));
  // Decision of 20/11/2026: on the European stack the forge is no longer asked for at all. What is
  // to prepare names the host, the email service, the vault, and the registrar when a domain comes.
  const forgePrepareText = sectionOf(read("scripts/forge/providers/forgejo/SETUP.md"), "prepare");
  const euroForge = euro.capabilities.find((c) => c.capability === "forge");
  check("pile européenne (18/12/2026) : la forge est GitHub, facultative, pas encore choisie, avec la section de sa question", euroForge?.provider === "github" && euroForge.optional === true && euroForge.choice === "ask" && euroForge.procedure === "scripts/stack/START.md#forge-choice", JSON.stringify(euroForge));
  check("pile européenne : à part cette forge facultative, la liste « à préparer » ne nomme que l'hébergeur, le service d'e-mail, le coffre et le registrar", euro.capabilities.filter((c) => c.capability !== "forge").every((c) => /Scaleway|Brevo|Bitwarden|registrar/i.test(`${c.displayName} ${c.provider}`)) && !euro.keys.some((k) => k.serves.includes("forge") || /forge/i.test(`${k.item} ${k.service}`)) && euro.keys.every((k) => /Scaleway|Brevo/i.test(k.service)), JSON.stringify({ capabilities: euro.capabilities.map((c) => `${c.capability}:${c.displayName}:${c.provider}`), keys: euro.keys.map((k) => `${k.item}:${k.service}`) }));
  // Décision de l'auteur du 21/11/2026 : la forge disparaît entièrement de /start-hypervibe-code sur cette pile.
  check("... et Forgejo n'y est plus : aucune clé de forge à faire, aucun champ optional au niveau du plan", euro.optional === undefined && !/forgejo/i.test(JSON.stringify(euro.capabilities)) && !/forge/i.test(JSON.stringify(euro.keys)), JSON.stringify({ optional: euro.optional, keys: euro.keys.map((k) => k.item) }));
  check("... le libellé de la pile ne nomme plus aucune forge", !/forge|Forgejo/i.test(euro.stack.about) && !/forge|Forgejo/i.test(PRESETS.euro.about), euro.stack.about);
  check("... la pile par défaut garde sa forge dans sa liste : rien n'y change", perf.capabilities.some((c) => c.capability === "forge") && perf.optional === undefined && perf.keys.length === perfKeys.length);
  {
    const back = applyPreset(euroManifest, "perf", { replace: true });
    check("revenir de la pile européenne à la pile par défaut : refusé sans --replace ; avec, chaque capacité reprend le module de la pile, et ce que la pile quittée avait choisi sans que celle-ci le décide (le service d'e-mail) est retiré, dit", applyPreset(euroManifest, "perf").conflicts.length > 0 && back.manifest.host === "vercel" && back.manifest.forge === "github" && back.manifest.dns === "cloudflare" && back.manifest.email === undefined && back.removed.length === 1 && back.removed[0].capability === "email" && back.removed[0].from === "brevo", JSON.stringify({ manifest: back.manifest, removed: back.removed }));
    check("... un module choisi hors de toute pile n'est pas retiré, et appliquer une pile sans --replace ne retire jamais rien", applyPreset({ ...euroManifest, email: "resend" }, "perf", { replace: true }).manifest.email === "resend" && applyPreset({ email: "brevo" }, "perf").manifest.email === "brevo" && applyPreset({ email: "brevo" }, "perf").removed.length === 0);
  }
  check("pile européenne : la fiche de la forge dit qu'un site construit chez son hébergeur n'a besoin d'aucune forge, et, ailleurs, que l'instance est apportée par la personne, avec ce qu'il faut demander de son exécuteur", /needs no forge at all/.test(forgePrepareText) && /the person brings the instance/.test(forgePrepareText) && /build an image with Docker/.test(forgePrepareText));
  // The forge of the European stack, read again on 19/11/2026: no managed offer gives the instance
  // AND a runner able to build an image. Nothing may let a person believe a managed offer is enough.
  {
    const forgeSheet = read("scripts/forge/providers/forgejo/SETUP.md");
    const forgePrepare = forgePrepareText;
    const choose = sectionOf(forgeSheet, "choose");
    check("forge de la pile européenne : « à préparer » dit une instance ET une machine avec Docker pour l'exécuteur, et qu'aucune offre gérée ne donne les deux", /an instance AND a machine with Docker for its runner: no managed offer found gives both/.test(forgePrepare) && /\*\*plus\*\* a machine with Docker for the runner/.test(forgePrepare));
    check("... `#choose` le dit d'abord, date ses offres, et ne laisse plus croire qu'une offre fournit l'exécuteur ni que la plus petite est proposée", /a managed instance alone is not enough today/.test(choose) && /2026-11-19/.test(choose) && /\*\*No runner\*\*/.test(choose) && /\*\*No managed runner\*\*/.test(choose) && !/a runner depending on the offer/.test(forgeSheet) && !/9\.90 EUR excluding VAT a month for the smallest offer/.test(forgeSheet) && !/An offer may provide one/.test(forgeSheet));
    const { COSTS } = await load("forge/providers/forgejo/sheet.mjs");
    check("... les coûts du module disent la même chose (plus de prix à 9,90, la machine de l'exécuteur en plus)", COSTS.checked === "2026-11-19" && !COSTS.prices.some((p) => p.amount === 9.9) && COSTS.prices.some((p) => /machine with Docker for the runner/.test(p.item)) && COSTS.billedWhen.some((b) => /neither offer includes/.test(b)));
    const startDocs = `${read("skills/start-hypervibe-code/DOC.md")}\n${read("skills/start-hypervibe-code/DOC.fr.md")}`;
    check("... et les pages de /start-hypervibe-code aussi (plus de « dizaine d'euros » pour une offre qui suffirait)", !/dizaine d'euros par mois\) ou vous installez|from about ten euros a month\) or you install/.test(startDocs) && !/Une forge n'est pas nécessaire|A forge is not needed|Forgejo|branchez une forge|plug in a forge/.test(startDocs) && !/Aujourd'hui il vous en faut une|Today you need one|une instance Forgejo que vous apportez|a Forgejo instance you bring|trentaine d'euros|thirty euros/.test(startDocs) && /\/start-hypervibe-code pile=perf/.test(read("skills/start-hypervibe-code/DOC.fr.md")) && /\/start-hypervibe-code pile=perf/.test(read("skills/start-hypervibe-code/DOC.md")));
  }
  check("le libellé de la pile européenne dit ce qu'elle change pour le domaine (il reste au registrar, le site sur www), ce qu'elle n'inclut pas (les adresses routées) et ce qui n'est pas encore européen (le coffre)", /stays where it is, at its registrar/.test(PRESETS.euro.about) && /www\.<your domain>/.test(PRESETS.euro.about) && /Not included: addresses at your domain/.test(PRESETS.euro.about) && /Not European yet: the vault/.test(PRESETS.euro.about), PRESETS.euro.about);

  // Several stacks on one machine (scripts/stack/resolve.mjs): the first level of the machine's
  // manifest is a stack, named, `stacks` carries the others, and `--stack <id>` says which one
  // the command is about. The flag is read on the command line, so the command itself is run
  // (plan reads files only; a stack that is refused stops the command before anything is read).
  {
    const [first, second] = ["perf", "euro"];
    const firstManifest = applyPreset({}, first).manifest;
    const several = homeOf("several", { ...firstManifest, stack: first, stacks: { [second]: euroManifest } });
    const command = (cmd, ...flags) => {
      const env = { ...process.env, HYPERVIBE_STACK_HOME: several };
      delete env.HYPERVIBE_STACK_ID;
      const r = spawnSync(process.execPath, [join(SCRIPTS, "stack", "readiness.mjs"), cmd, ...flags], { encoding: "utf8", env, windowsHide: true });
      let out = null;
      try {
        out = JSON.parse(r.stdout);
      } catch {
        out = null;
      }
      return { code: r.status, out };
    };
    const planOf = (...flags) => command("plan", ...flags);
    const listed = (p) => JSON.stringify([(p?.capabilities ?? []).map((c) => [c.capability, c.provider]), (p?.unresolved ?? []).map((u) => u.capability)]);
    const named = planOf("--stack", second);
    check("plan --stack : sur un poste qui porte plusieurs piles, la pile nommée est celle qu'on prépare, comme si elle était seule, et pas la première", named.code === 0 && listed(named.out) === listed(euro) && listed(named.out) !== listed(perf), listed(named.out));
    check("... la pile du premier niveau se nomme comme les autres, et se lit au premier niveau", listed(planOf("--stack", first).out) === listed(perf));
    const unnamed = planOf();
    check("... sans pile nommée, ce que les piles ne répondraient pas pareil n'est pas résolu : dit avec les piles à nommer, jamais lu au premier niveau", unnamed.code === 0 && unnamed.out.unresolved.some((u) => u.capability === "host" && u.reason.includes(`${first}: `) && u.reason.includes(`${second}: `) && /HYPERVIBE_STACK_ID/.test(u.reason)) && !unnamed.out.capabilities.some((c) => c.capability === "host"), JSON.stringify(unnamed.out?.unresolved));
    for (const cmd of ["plan", "check"]) {
      const absent = command(cmd, "--stack", "ailleurs");
      check(`${cmd} --stack d'une pile que le poste ne porte pas : arrêt en erreur (7) avant toute autre lecture, les piles du poste listées, celle du premier niveau en tête`, absent.code === EXIT.NOT_CONFIGURED && JSON.stringify(absent.out?.stacks) === JSON.stringify([first, second]) && absent.out.error.includes(`${first}, ${second}`) && absent.out.capabilities === undefined && absent.out.vault === undefined, JSON.stringify(absent));
      const invalid = command(cmd, "--stack", "../ailleurs");
      check(`${cmd} --stack d'un nom qui n'est pas un identifiant de pile : arrêt en erreur (1), rien n'est lu`, invalid.code === EXIT.ERROR && /HYPERVIBE_STACK_ID/.test(invalid.out?.error ?? "") && invalid.out.capabilities === undefined, JSON.stringify(invalid));
    }
    // The stack a project's manifest names is checked the same way, with no --stack: before
    // anything else is read.
    const projectOn = (name, marker) => {
      const dir = join(WORK, name);
      mkdirSync(join(dir, ".hypervibe"), { recursive: true });
      writeFileSync(join(dir, ".hypervibe", "stack.json"), JSON.stringify({ stack: marker }), "utf8");
      return dir;
    };
    check("plan --project-dir d'un projet qui nomme une pile du poste : c'est elle qu'on prépare", listed(planOf("--project-dir", projectOn("projet-seconde", second)).out) === listed(euro));
    for (const cmd of ["plan", "check"]) {
      const stray = command(cmd, "--project-dir", projectOn("projet-ailleurs", "ailleurs"));
      check(`${cmd} --project-dir d'un projet dont le repère nomme une pile que le poste ne porte pas, sans --stack : arrêt en erreur (7) avant toute autre lecture, les piles du poste listées`, stray.code === EXIT.NOT_CONFIGURED && JSON.stringify(stray.out?.stacks) === JSON.stringify([first, second]) && stray.out.capabilities === undefined && stray.out.vault === undefined, JSON.stringify(stray));
      const noId = command(cmd, "--project-dir", projectOn("projet-sans-identifiant", 42));
      check(`${cmd} --project-dir d'un projet dont le repère n'est pas un identifiant : arrêt en erreur (1), rien n'est lu`, noId.code === EXIT.ERROR && /"stack" must be the id of a stack/.test(noId.out?.error ?? "") && noId.out.capabilities === undefined, JSON.stringify(noId));
      const against = command(cmd, "--project-dir", projectOn("projet-seconde", second), "--stack", first);
      check(`${cmd} --stack contre le repère du projet : arrêt en erreur (1), ni l'une ni l'autre n'est prise`, against.code === EXIT.ERROR && /contradict/.test(against.out?.error ?? ""), JSON.stringify(against));
    }
    const usage = planOf("--stack");
    check("... --stack sans valeur : erreur d'usage, rien n'est lu", usage.code === EXIT.ERROR && /--stack <id>/.test(usage.out?.error ?? ""), JSON.stringify(usage));
  }

  // ── 3. check: where the stack stands, against fakes ─────────────────────────
  console.log("\n── check : où en est la pile, capacité par capacité ──");
  const KEYS = {
    keys: [
      { item: "ACCOUNT_A", service: "A", rights: ["SetOne", "SetTwo", "SetThree", "OrgSet"], from: [{ capability: "host", rights: ["SetOne", "OrgSet"] }, { capability: "db", rights: ["SetTwo", "OrgSet"] }, { capability: "storage", rights: ["SetThree"] }, { capability: "clock", rights: ["SetOne"] }] },
      { item: "ZONE_B", service: "B", rights: ["Zone · DNS · Edit"], from: [{ capability: "dns", rights: ["Zone · DNS · Edit"] }] },
      { item: "FORGE_C", service: "C", rights: [], from: [{ capability: "forge" }] },
    ],
  };
  const calls = [];
  const fake = (answers) => (script, args) => {
    const key = `${script} ${args.join(" ")}`.trim();
    calls.push(key);
    const a = answers[key] ?? answers[script] ?? { code: 0, out: {} };
    return { code: a.code ?? 0, out: a.out ?? null, text: a.text ?? (a.out ? JSON.stringify(a.out) : "") };
  };
  const ok = (provider, more = {}) => ({ out: { provider, displayName: provider.toUpperCase(), signedIn: true, missing: [], untried: [], ...more } });
  const base = {
    "vault/vault.mjs status": { text: "unlocked" },
    "vault/vault.mjs account": { out: { signedIn: true } },
    "audit-clis.mjs --json": { out: { results: [] } },
    "dns/dns.mjs requirements": { out: { clis: [] } },
    "dns/dns.mjs status": ok("zone-b"),
    "storage/storage.mjs requirements": { code: 1, out: { error: "no such verb" } },
    "storage/storage.mjs status": ok("store", { setup: "scripts/storage/providers/store/SETUP.md" }),
    "forge/forge.mjs requirements": { out: { clis: [], setup: "scripts/forge/providers/fg/SETUP.md" } },
    "forge/forge.mjs status": ok("fg", { automations: { ready: true, builds: "unverified", procedure: "scripts/forge/providers/fg/SETUP.md#runner" } }),
    "forge/forge.mjs git-sign-in": { out: { state: "ready" } },
    "host/host.mjs requirements": { out: { clis: [], setup: "scripts/host/providers/h/SETUP.md" } },
    "host/host.mjs status": ok("h", { build: "image" }),
    "host/host.mjs repository-app": { code: 6, out: { error: "not supported" } },
    "db/db.mjs requirements": { out: { clis: [] } },
    "db/db.mjs status": ok("pg"),
    "db/db.mjs scope": { code: 6, out: {} },
    "email/email.mjs providers": { out: { providers: [{ provider: "m1" }, { provider: "m2" }] } },
    "email/email.mjs which": { out: { provider: "m1", how: "organisation" } },
    "email/email.mjs status --provider m1": ok("m1"),
    "ai/ai.mjs requirements": { out: { clis: [], atFirstUse: false } },
    "ai/ai.mjs status": ok("gen"),
    "clock/clock.mjs requirements --machine": { out: { clis: [] } },
    "clock/clock.mjs status --machine": { out: { provider: "ck", displayName: "CK", connected: true, state: "deployed", upToDate: true, alert: "set", runsCode: true, missing: [], untried: [] } },
    "clock/clock.mjs migrate --machine --dry-run": { out: { nothing: true } },
    "clock/clock.mjs jobs --machine": { out: { jobs: [{ project: null, task: "quotas", module: { job: "usage" } }] } },
    "clock/clock.mjs watch-status --machine": { out: { watch: "set", problems: [] } },
  };
  const run = async (over = {}) => {
    calls.length = 0;
    return readiness.check({ projectDir: null, run: fake({ ...base, ...over }), keysOf: async () => KEYS });
  };

  // The vault's tool did not answer in time: not a closed vault, so neither 2 nor 3 (which send the
  // caller to the unlock window), nothing else asked, and the sentence never says to open it.
  {
    const mute = await run({ "vault/vault.mjs status": { text: "unresponsive" } });
    check("l'outil du coffre ne répond pas : ni 2 ni 3, le coffre dit non fermé, jamais « ouvre-le », et rien d'autre n'est demandé", mute.code === EXIT.ERROR && mute.out.vault.state === "unresponsive" && /the vault is not closed, do not open it again/.test(mute.out.next?.what ?? "") && !/: open it/.test(mute.out.next?.what ?? "") && !calls.some((c) => !c.startsWith("vault/")), JSON.stringify({ code: mute.code, next: mute.out.next, calls }));
    const shut = await run({ "vault/vault.mjs status": { text: "expired" } });
    check("... et une session finie reste une session finie : 3, à rouvrir", shut.code === EXIT.EXPIRED && /the vault is expired: open it/.test(shut.out.next?.what ?? ""), JSON.stringify(shut.out.next));
  }

  let r = await run();
  check("tout est prêt : code 0, `ready`, aucune clé à faire, chaque capacité prête", r.code === 0 && r.out.ready === true && r.out.keys.length === 0 && r.out.capabilities.every((c) => c.state === "ready" && c.items.length === 0), JSON.stringify(r.out.capabilities.map((c) => [c.capability, c.state, c.items])));
  check("... les capacités sont rendues dans l'ordre de la mise en place (l'hébergeur interrogé avant la forge), l'horloge de la machine avec --machine", JSON.stringify(r.out.capabilities.map((c) => c.capability)) === JSON.stringify(readiness.ORDER.filter((c) => c !== "vault")) && calls.indexOf("host/host.mjs status") < calls.indexOf("forge/forge.mjs status") && calls.includes("clock/clock.mjs status --machine") && !calls.includes("clock/clock.mjs status"));
  {
    // The AI (22/11/2026, the European agent, lot B): a module whose key is asked at first use is not
    // /start-hypervibe-code's: nothing said of it, its status never asked; one that lives on the account's key is
    // checked like the others, never blocking.
    const premier = await run({ "ai/ai.mjs requirements": { out: { clis: [], atFirstUse: true } } });
    check("l'IA dont la clé se demande au premier besoin : /start-hypervibe-code n'en dit rien et ne la lit pas", !premier.out.capabilities.some((c) => c.capability === "ai") && !calls.includes("ai/ai.mjs status") && premier.code === 0, JSON.stringify(premier.out.capabilities.map((c) => c.capability)));
    const sansDroit = await run({ "ai/ai.mjs status": ok("gen", { missing: ["GenerativeApisModelAccess"], procedure: "scripts/ai/providers/gen/SETUP.md#rights" }) });
    const ia = sansDroit.out.capabilities.find((c) => c.capability === "ai");
    check("... celle qui vit sur la clé du compte : son droit manquant est dit, sans bloquer la pile", ia?.state === "missing" && ia.items.some((i) => i.kind === "rights" && i.rights.includes("GenerativeApisModelAccess")) && ia.blocking === false && sansDroit.code === 0, JSON.stringify(ia));
  }
  check("... ce que la forge ne sait pas dire d'elle-même (construire une image) est dit, jamais coché", r.out.capabilities.find((c) => c.capability === "forge").notes.some((n) => /build an image/.test(n)));

  r = await run({ "vault/vault.mjs status": { text: "locked" } });
  check("coffre fermé : code 2, rien d'autre n'est demandé, aucune capacité dite à configurer", r.code === EXIT.LOCKED && r.out.next?.capability === "vault" && calls.every((c) => c.startsWith("vault/")) && r.out.capabilities.every((c) => c.state === "unknown" && c.items.length === 0), calls.join(" | "));
  r = await run({ "db/db.mjs status": { code: EXIT.EXPIRED, out: { error: "The vault is closed" } } });
  check("coffre refermé en cours de route : code 3, jamais « clé absente »", r.code === EXIT.EXPIRED && r.out.vault.state === "expired");

  // The first European run: a key filed for the storage, said ready for the site and the database.
  r = await run({
    "host/host.mjs status": ok("h", { build: "image", missing: ["SetOne (on all Projects)", "OrgSet (on the organisation)"], procedure: "scripts/host/providers/h/SETUP.md#rights" }),
    "db/db.mjs status": ok("pg", { missing: ["SetTwo (on all Projects)"], procedure: "scripts/db/providers/pg/SETUP.md#rights" }),
  });
  const host = r.out.capabilities.find((c) => c.capability === "host");
  const db = r.out.capabilities.find((c) => c.capability === "db");
  check("une clé présente n'est pas « prête » : le site et la base disent les droits qui manquent, et le site bloque", r.code === 1 && r.out.ready === false && host.state === "missing" && host.items[0].kind === "rights" && host.items[0].blocking === true && db.state === "missing" && db.items[0].blocking === false, JSON.stringify([host, db]));
  check("... UNE clé à compléter, pour tout ce qu'elle sert, avec tout ce qui manque, en une visite", r.out.keys.length === 1 && r.out.keys[0].item === "ACCOUNT_A" && r.out.keys[0].state === "to-complete" && ["SetOne (on all Projects)", "OrgSet (on the organisation)", "SetTwo (on all Projects)"].every((m) => r.out.keys[0].missing.includes(m)) && ["host", "db", "storage", "clock"].every((c) => r.out.keys[0].serves.includes(c)) && /--no-project --item ACCOUNT_A/.test(r.out.keys[0].compose) && r.out.keys[0].procedure === "scripts/stack/START.md#key", JSON.stringify(r.out.keys));
  check("... et la prochaine chose à faire est cette clé, par la fiche de la pile", r.out.next?.capability === "host" && r.out.next.procedure === "scripts/stack/START.md#key", JSON.stringify(r.out.next));

  r = await run({ "host/host.mjs status": { out: { provider: "h", displayName: "H", signedIn: false, reason: "not-configured", detail: "the key is not in the vault", procedure: "scripts/host/providers/h/SETUP.md#key", build: "image" } }, "storage/storage.mjs status": { out: { provider: "store", signedIn: false, detail: "no key", procedure: "scripts/storage/providers/store/SETUP.md#rights" } } });
  check("clé absente : UNE clé à faire avec TOUS les droits de ce qu'elle sert, jamais ceux d'une seule capacité", r.out.keys.length === 1 && r.out.keys[0].state === "to-make" && r.out.keys[0].missing.length === 4 && r.out.keys[0].rights.length === 4, JSON.stringify(r.out.keys));

  // A key the provider refuses is neither absent nor in doubt: made again by the gesture its module
  // has for it. "to-make" sent it to a script that answered "the vault holds it already", for ever.
  {
    const RENEWABLE = { keys: KEYS.keys.map((k) => (k.item === "ACCOUNT_A" ? { ...k, renew: { script: "scripts/x.mjs", args: ["--renew"] } } : k)) };
    const go = (over, keys = RENEWABLE) => readiness.check({ projectDir: null, run: fake({ ...base, ...over }), keysOf: async () => keys });
    const refusee = {
      "host/host.mjs status": { out: { provider: "h", signedIn: false, keyRefused: true, reason: "refused the key", procedure: "scripts/host/providers/h/SETUP.md#key-renew", build: "image" } },
      "storage/storage.mjs status": { out: { provider: "store", signedIn: false, detail: "refused", procedure: "p" } },
      "db/db.mjs status": { out: { provider: "pg", signedIn: false, reason: "refused", detail: "refused" } },
    };
    r = await go(refusee);
    check("clé refusée par le fournisseur, et refaisable : UNE clé `to-renew`, et le site bloque", r.out.keys.length === 1 && r.out.keys[0].state === "to-renew" && r.code === 1 && r.out.next?.procedure === "scripts/stack/START.md#key", JSON.stringify(r.out.keys));
    r = await go(refusee, KEYS);
    check("... sans geste pour la refaire : `to-make`, comme avant", r.out.keys[0]?.state === "to-make", JSON.stringify(r.out.keys));
    const panne = { code: 1, out: { error: "The provider's account API could not be reached (ECONNRESET)." } };
    r = await go({ "host/host.mjs status": panne, "storage/storage.mjs status": panne, "db/db.mjs status": { out: { provider: "pg", signedIn: false, reason: "unreachable", detail: "no answer" } } });
    check("un réseau en panne ne dit rien de la clé : inconnu, aucune clé à faire ni à refaire, jamais prêt", r.out.keys.length === 0 && r.out.ready === false && ["host", "storage", "db"].every((c) => r.out.capabilities.find((x) => x.capability === c).state === "unknown") && /ECONNRESET/.test(r.out.capabilities.find((x) => x.capability === "host").items[0].what), JSON.stringify([r.out.keys, r.out.capabilities.map((c) => [c.capability, c.state])]));
    // The AI's module says it with `connected: true`: a key is there, nothing is known of it.
    const muet = { out: { provider: "x", connected: true, reason: "unreachable", detail: "ECONNRESET" } };
    r = await go({ "ai/ai.mjs status": muet });
    check("... dit par un module qui a une clé et n'a pas eu de réponse : inconnu aussi, jamais prêt", ["ai"].every((c) => r.out.capabilities.find((x) => x.capability === c)?.state === "unknown"), JSON.stringify(r.out.capabilities.map((c) => [c.capability, c.state])));
    r = await go({ "clock/clock.mjs status --machine": { out: { provider: "ck", connected: false, reason: "rights", detail: "may not", procedure: "scripts/clock/providers/ck/SETUP.md#key" } } });
    check("une clé qui n'a pas le droit demandé se complète, elle ne se refait pas", r.out.keys[0]?.state === "to-complete", JSON.stringify(r.out.keys));

    // The key's own end: a reminder on the clock, once the clock is there, whichever came first.
    const ends = { "host/host.mjs status": ok("h", { build: "image", keyExpiresAt: "2027-11-23T00:00:00Z" }) };
    const jobs = (expiresAt) => ({ "clock/clock.mjs jobs --machine": { out: { jobs: [{ project: null, task: "quotas", module: { job: "usage" } }, ...(expiresAt ? [{ project: "account-account-a", task: "expiry-account-key", kind: "expiry", what: "account-key", expiresAt }] : [])] } } });
    const reminder = (x) => x.out.capabilities.find((c) => c.capability === "clock").items.find((i) => i.keyExpiresAt);
    r = await go({ ...ends, ...jobs(null) });
    check("la clé du compte a une fin et l'horloge ne la rappelle pas : dit, avec tout ce qu'il faut pour poser le rappel, sans bloquer", r.code === 0 && reminder(r)?.procedure === "scripts/clock/START.md#account-key" && reminder(r).project === "account-account-a" && reminder(r).keyExpiresAt === "2027-11-23T00:00:00Z" && reminder(r).blocking === false, JSON.stringify(r.out.capabilities.find((c) => c.capability === "clock")));
    r = await go({ ...ends, ...jobs("2027-11-23T00:00:00.000Z") });
    check("... rappel posé à cette date : rien à dire", !reminder(r) && r.code === 0);
    r = await go({ ...ends, ...jobs("2026-11-23T00:00:00.000Z") });
    check("... clé refaite, rappel resté à l'ancienne date : à remettre à la nouvelle", Boolean(reminder(r)));
    r = await go(jobs(null));
    check("... une clé sans fin, ou dont la fin n'est pas lue : aucun rappel demandé", !reminder(r));
    const { jobProblems } = await load("clock/contract.mjs");
    check("... et le rappel proposé est un job que l'horloge accepte", jobProblems({ project: "account-scaleway", task: "expiry-account-key", kind: "expiry", schedule: "0 7 * * *", expiresAt: "2027-11-23T00:00:00Z", what: "account-key" }).length === 0);
    const start = read("scripts/stack/START.md");
    const horloge = sectionOf(read("scripts/clock/START.md"), "account-key");
    check("les fiches disent comment refaire la clé (to-renew, renew.script, les sorties) et poser le rappel", /`to-renew`/.test(start) && start.includes('<renew.script>" <renew.args> --item <item>') && /refused: true/.test(start) && /expiry-account-key/.test(horloge) && /"what":"account-key"/.test(horloge) && /refresh-secrets --machine/.test(start) && read("scripts/host/providers/scaleway/SETUP.md").includes("{#key-renew}") && /`to-renew`/.test(read("skills/start-hypervibe-code/SKILL.md")));
  }

  // The forge that cannot run an automation: blocking only when the site deploys through one.
  const noRunner = ok("fg", { automations: { ready: false, reason: "no runner online", builds: "unverified", procedure: "scripts/forge/providers/fg/SETUP.md#runner" } });
  r = await run({ "forge/forge.mjs status": noRunner });
  let forge = r.out.capabilities.find((c) => c.capability === "forge");
  check("aucun automatisme ne peut tourner, hébergeur qui ne déploie que par l'automatisme : bloquant, avant tout premier projet, avec la section à suivre", r.code === 1 && forge.state === "missing" && forge.items.some((i) => i.kind === "automations" && i.blocking === true && i.procedure === "scripts/forge/providers/fg/SETUP.md#runner"), JSON.stringify(forge));
  r = await run({ "forge/forge.mjs status": noRunner, "host/host.mjs status": ok("h", { build: "source" }) });
  forge = r.out.capabilities.find((c) => c.capability === "forge");
  check("... le même constat avec un hébergeur qui déploie de lui-même : une note, jamais un blocage", r.code === 0 && forge.state === "ready" && forge.items.length === 0 && forge.notes.some((n) => /would wait/.test(n)), JSON.stringify(forge));
  // Décision du 20/11/2026, puis de l'auteur le 21/11/2026 : un hébergeur qui construit le site
  // lui-même, lancé du poste (son statut le dit : selfBuild), sort la forge de /start-hypervibe-code tout entière.
  // Elle n'est plus interrogée, ni rendue, ni comptée : ni ligne, ni clé, ni prochaine étape.
  const builds = ok("h", { build: "image", selfBuild: { by: "task" } });
  // A machine whose forge is not optional (a forge written plainly, as before 18/12/2026): the rule
  // of 21/11/2026 holds as it was.
  process.env.HYPERVIBE_STACK_HOME = homeOf("forge-plain", { host: "scaleway", forge: "github" });
  const sansForge = (res) => !res.out.capabilities.some((c) => c.capability === "forge") && !res.out.keys.some((k) => k.serves.includes("forge")) && res.out.next?.capability !== "forge" && !calls.some((c) => c.startsWith("forge/"));
  r = await run({ "forge/forge.mjs status": noRunner, "host/host.mjs status": builds });
  check("hébergeur qui construit lui-même, forge sans exécuteur : prêt, et la forge n'est ni interrogée ni rendue", r.code === 0 && r.out.ready === true && sansForge(r), JSON.stringify({ capabilities: r.out.capabilities.map((c) => c.capability), calls }));
  r = await run({ "forge/forge.mjs status": { out: { provider: "fg", displayName: "FG", signedIn: false, reason: "not-configured", detail: "no address and no key", procedure: "scripts/forge/providers/fg/SETUP.md#sign-in" } }, "host/host.mjs status": builds });
  check("... et sans forge du tout (aucune clé) : prêt, rien de la forge : ni manque, ni clé à faire, ni prochaine étape, ni phrase", r.code === 0 && r.out.ready === true && sansForge(r) && !JSON.stringify(r.out).includes("forge is"), JSON.stringify({ capabilities: r.out.capabilities.map((c) => c.capability), keys: r.out.keys, next: r.out.next }));
  r = await run({ "forge/forge.mjs git-sign-in": { out: { state: "missing" } }, "host/host.mjs status": builds });
  check("... et git sans accès à la forge : rien n'en est dit non plus", r.code === 0 && sansForge(r));
  calls.length = 0;
  r = await readiness.check({ projectDir: null, only: ["forge"], run: fake({ ...base, "forge/forge.mjs status": noRunner, "host/host.mjs status": builds }), keysOf: async () => KEYS });
  check("... demandée seule (--for forge), la forge est lue comme avant : le choix ne vaut que quand l'hébergeur a répondu", r.out.capabilities.length === 1 && r.out.capabilities[0].capability === "forge" && r.out.capabilities[0].state === "ready" && r.out.capabilities[0].notes.some((n) => /would wait/.test(n)) && calls.includes("forge/forge.mjs status"), JSON.stringify(r.out.capabilities));
  // Décision de l'auteur du 18/12/2026 : sur la pile européenne, la forge est GitHub, FACULTATIVE.
  // Avant la réponse : une seule ligne, la question, rien de la forge n'est lu, jamais bloquante.
  // Oui : la forge préparée comme une autre, jamais bloquante. Non : plus rien de la forge.
  {
    const choice = (use) => homeOf(`forge-choice-${use}`, { host: "scaleway", forge: { provider: "github", optional: true, ...(use === "ask" ? {} : { use: use === "use" }) } });
    process.env.HYPERVIBE_STACK_HOME = choice("ask");
    r = await run({ "host/host.mjs status": builds });
    let fg = r.out.capabilities.find((c) => c.capability === "forge");
    check("forge facultative, pas encore choisie : une ligne, la question (kind choice), jamais bloquante, rien de la forge lu", r.code === 0 && r.out.ready === true && fg?.choice === "ask" && Boolean(fg.provider) && Boolean(fg.displayName) && fg.blocking === false && fg.items.length === 1 && fg.items[0].kind === "choice" && fg.items[0].procedure === "scripts/stack/START.md#forge-choice" && !calls.some((c) => c.startsWith("forge/")), JSON.stringify({ fg, calls }));
    check("... et la question est la prochaine étape quand rien d'autre n'attend, jamais une étape bloquante", r.out.next?.capability === "forge" && r.out.next.optional === true, JSON.stringify(r.out.next));
    process.env.HYPERVIBE_STACK_HOME = choice("use");
    r = await run({ "host/host.mjs status": builds, "forge/forge.mjs git-sign-in": { out: { state: "missing" } } });
    fg = r.out.capabilities.find((c) => c.capability === "forge");
    check("forge facultative choisie : lue comme une autre, ce qui manque est dit, mais rien ne bloque", r.code === 0 && r.out.ready === true && fg?.choice === "use" && fg.blocking === false && fg.items.length > 0 && fg.items.every((i) => i.blocking === false) && calls.includes("forge/forge.mjs status"), JSON.stringify(fg));
    check("... et l'application de l'hébergeur sur la forge n'est pas demandée (le site ne passe jamais par elle)", !calls.includes("host/host.mjs repository-app"));
    process.env.HYPERVIBE_STACK_HOME = choice("none");
    r = await run({ "host/host.mjs status": builds });
    check("forge facultative refusée : plus rien de la forge, ni ligne, ni clé, ni appel", r.code === 0 && r.out.ready === true && sansForge(r), JSON.stringify(r.out.capabilities.map((c) => c.capability)));
    process.env.HYPERVIBE_STACK_HOME = homeOf("forge-plain", { host: "scaleway", forge: "github" });
  }
  r = await run({ "forge/forge.mjs git-sign-in": { out: { state: "missing" } } });
  forge = r.out.capabilities.find((c) => c.capability === "forge");
  check("git sans accès à la forge : bloquant, avec la section du module", r.code === 1 && forge.items.some((i) => i.procedure === "scripts/forge/providers/fg/SETUP.md#git-sign-in" && i.blocking));

  // A forge the person has not got yet: the module's own section, where the sheet explains the ways.
  r = await run({ "forge/forge.mjs status": { out: { provider: "fg", displayName: "FG", signedIn: false, reason: "not-configured", detail: "The instance's address is not set", procedure: "scripts/forge/providers/fg/SETUP.md#instance" } } });
  forge = r.out.capabilities.find((c) => c.capability === "forge");
  check("forge sans adresse : la section de la fiche du module (où elle explique les voies), et la fiche de /start-hypervibe-code pour la forge", forge.items[0].procedure === "scripts/forge/providers/fg/SETUP.md#instance" && forge.start === "scripts/forge/START.md" && forge.items[0].blocking === true, JSON.stringify(forge));

  // The email service: the stack's is the choice; none chosen, the candidates and the proposal.
  r = await run({ "email/email.mjs status --provider m1": { out: { provider: "m1", signedIn: false, reason: "no key" } } });
  let email = r.out.capabilities.find((c) => c.capability === "email");
  check("service d'e-mail de la pile sans clé : un seul fournisseur, aucun candidat proposé, jamais bloquant", email.provider === "m1" && email.items.length === 1 && email.items[0].candidates === undefined && email.items[0].provider === "m1" && email.items[0].blocking === false && r.code === 0 && !calls.includes("email/email.mjs status --provider m2"), JSON.stringify(email));
  r = await run({ "email/email.mjs which": { out: { provider: null, proposed: { provider: "m2", reason: "narrow keys" } } }, "email/email.mjs status --provider m1": { out: { signedIn: false } }, "email/email.mjs status --provider m2": { out: { signedIn: false } } });
  email = r.out.capabilities.find((c) => c.capability === "email");
  check("aucun service d'e-mail choisi : les candidats et la proposition, par la fiche de /start-hypervibe-code pour l'e-mail", email.items[0].candidates?.length === 2 && email.items[0].proposed?.provider === "m2" && email.items[0].procedure === "scripts/email/START.md#choose");

  // The clock: its key blocks, its creation never does.
  r = await run({ "clock/clock.mjs status --machine": { out: { provider: "ck", connected: true, state: "absent", reason: "absent", alert: "missing", runsCode: true, missing: [], untried: [] } } });
  let clock = r.out.capabilities.find((c) => c.capability === "clock");
  check("horloge à créer : une étape de sa fiche, jamais un blocage", r.code === 0 && clock.items.length === 1 && clock.items[0].blocking === false && clock.items[0].procedure === "scripts/clock/START.md#clock", JSON.stringify(clock));
  r = await run({ "clock/clock.mjs status --machine": { out: { provider: "ck", connected: true, state: "absent", reason: "absent", missing: ["SetOne (on all Projects)"], untried: [], rightsProcedure: "scripts/clock/providers/ck/SETUP.md#rights", procedure: "scripts/clock/providers/ck/SETUP.md#setup" } } });
  clock = r.out.capabilities.find((c) => c.capability === "clock");
  check("clé de l'horloge sans ses droits : bloquant, par la section des droits (jamais celle de la création)", r.code === 1 && clock.items[0].kind === "rights" && clock.items[0].procedure === "scripts/clock/providers/ck/SETUP.md#rights" && r.out.keys[0]?.item === "ACCOUNT_A");

  // A clock in place: what /start-hypervibe-code has always looked at beside it, each a read, never blocking.
  r = await run({ "clock/clock.mjs jobs --machine": { out: { jobs: [{ project: "site", task: "digest" }] } }, "clock/clock.mjs watch-status --machine": { out: { watch: "absent" } }, "clock/clock.mjs migrate --machine --dry-run": { out: { migrated: [{ name: "old-backup" }] } } });
  clock = r.out.capabilities.find((c) => c.capability === "clock");
  check("horloge en place : la veille des quotas absente, le veilleur à poser et les mécanismes d'une ancienne version sont dits, jamais bloquants", r.code === 0 && clock.items.length === 3 && clock.items.every((i) => i.blocking === false) && clock.items.some((i) => /quota watch/.test(i.what)) && clock.items.some((i) => /put in place with it/.test(i.what) && i.procedure === "scripts/clock/START.md#watch") && clock.items.some((i) => /earlier version/.test(i.what)), JSON.stringify(clock.items));
  check("... le veilleur n'est plus une offre à part (décision du 05/12/2026) : aucun élément ne porte `offer`, et la fiche de l'horloge le pose dans son étape sans question", clock.items.every((i) => !("offer" in i)) && /put in place in this step, without a question of its own/.test(read("scripts/clock/START.md")) && !/offered once, never set up without the user's word/.test(read("scripts/clock/START.md")), JSON.stringify(clock.items));
  check("... et ces questions sont des lectures (l'essai à blanc de la reprise, jamais la reprise)", calls.includes("clock/clock.mjs migrate --machine --dry-run") && !calls.some((c) => /^clock\/clock\.mjs (?:migrate --machine$|setup|register|update|watch-setup|refresh-secrets|unregister)/.test(c)) && !calls.some((c) => / (?:set-git-sign-in|scope --set|relax|deploy|connect|remove|destroy|create)\b/.test(c)), calls.join(" | "));

  // Tools: the default stack's command lines.
  r = await run({ "audit-clis.mjs --json": { out: { results: [{ tool: "fgcli", status: "logged-out" }, { tool: "hcli", status: "missing" }] } }, "forge/forge.mjs requirements": { out: { clis: [{ name: "fgcli", login: "fgcli whoami" }] } }, "host/host.mjs requirements": { out: { clis: [{ name: "hcli", login: "hcli whoami" }] } }, "forge/forge.mjs status": { out: { provider: "fg", signedIn: false, reason: "not signed in" } }, "host/host.mjs status": { out: { provider: "h", signedIn: false, reason: "not signed in", build: "source" } } });
  forge = r.out.capabilities.find((c) => c.capability === "forge");
  const h2 = r.out.capabilities.find((c) => c.capability === "host");
  check("outils manquants ou non connectés : dits une fois, par la fiche des outils, et aucune clé à faire pour ce qui se connecte par son outil", forge.items.length === 1 && forge.items[0].kind === "tool" && forge.items[0].procedure === "scripts/stack/START.md#tools" && h2.items.length === 1 && h2.items[0].tool === "hcli" && r.out.keys.length === 0, JSON.stringify([forge.items, h2.items, r.out.keys]));

  // A key in the vault instead of the command line's sign-in (bench of 23/12/2026): the check kept
  // asking for a sign-in that nothing needed any more.
  const byKey = async (status, signedIn) => {
    const x = await run({ "audit-clis.mjs --json": { out: { results: [{ tool: "hcli", status }] } }, "host/host.mjs requirements": { out: { clis: [{ name: "hcli", login: "hcli whoami" }] } }, "host/host.mjs status": { out: { provider: "h", displayName: "H", signedIn, reason: signedIn ? undefined : "not signed in", build: "source" } } });
    return x.out.capabilities.find((c) => c.capability === "host");
  };
  const k1 = await byKey("logged-out", true);
  const k2 = await byKey("missing", true);
  const k3 = await byKey("logged-out", false);
  check("une clé au coffre qui ouvre le compte vaut la connexion de la ligne de commande : rien ne manque", k1.state === "ready" && k1.items.length === 0, JSON.stringify(k1));
  check("... mais une ligne de commande absente manque toujours, et sans clé la connexion aussi", k2.items.length === 1 && k2.items[0].tool === "hcli" && k3.items.length === 1 && k3.items[0].tool === "hcli", JSON.stringify([k2.items, k3.items]));

  // ── 4. the rights of an account's key, read ─────────────────────────────────
  console.log("\n── Les droits d'une clé de compte, lus chez le fournisseur ──");
  const { keyReadiness, readKeyRights } = await load("storage/providers/s3/scaleway-rights.mjs");
  const account = ({ bearer = { type: "application", id: "app-1", name: "hypervibe" }, policies = [], rules = {}, refuse = null } = {}) => ({
    identity: async () => ({ bearer, organizationId: "org-1" }),
    listPolicies: async () => {
      if (refuse) throw Object.assign(new Error("may not"), { permission: true, status: 403 });
      return policies;
    },
    rulesOf: async (id) => rules[id] ?? [],
  });
  const needs = [{ set: "ContainersFullAccess", everywhere: true }, { set: "ObjectStorageFullAccess" }, { set: "IAMManager" }, { set: "ProjectManager" }];
  let k = await keyReadiness(account({ policies: [{ id: "p1", application_id: "app-1" }, { id: "p2", application_id: "another" }], rules: { p1: [{ permission_set_names: ["ObjectStorageFullAccess", "ContainersFullAccess"], project_ids: ["proj-1"] }], p2: [{ permission_set_names: ["IAMManager", "ProjectManager"], organization_id: "org-1" }] } }), needs, "sheet#rights");
  check("un jeu donné sur UN Project ne vaut pas « sur tous les Projects », et la politique d'un autre porteur ne compte pas", k.rightsRead === true && JSON.stringify(k.missing) === JSON.stringify(["ContainersFullAccess (on all Projects)", "IAMManager (on the organisation)", "ProjectManager (on the organisation)"]) && k.untried.length === 0 && k.procedure === "sheet#rights", JSON.stringify(k));
  k = await keyReadiness(account({ policies: [{ id: "p1", application_id: "app-1" }, { id: "p2", application_id: "app-1" }], rules: { p1: [{ permission_set_names: ["ObjectStorageFullAccess", "ContainersFullAccess"], organization_id: "org-1" }], p2: [{ permission_set_names: ["IAMManager", "ProjectManager"], organization_id: "org-1" }] } }), needs, "sheet#rights");
  check("tous les droits lus : rien ne manque, rien de non vérifié, aucune procédure à suivre", k.rightsRead === true && k.missing.length === 0 && k.untried.length === 0 && k.procedure === undefined, JSON.stringify(k));
  k = await keyReadiness(account({ bearer: { type: "user", id: "u-1", name: "a@b.c" } }), needs, "sheet#rights");
  check("clé portée par une personne : ses droits ne sont pas lus, donc jamais dits prêts", k.rightsRead === false && k.missing.length === 0 && k.untried.length === needs.length && /borne by a person/.test(k.rightsNote));
  k = await keyReadiness(account({ refuse: true }), needs, "sheet#rights");
  check("clé qui ne peut pas lire ses propres droits : le droit qui les lit est dit manquant, le reste non vérifié", k.rightsRead === false && JSON.stringify(k.missing) === JSON.stringify(["IAMManager (on the organisation)"]) && k.untried.length === needs.length - 1);
  const rights = await readKeyRights(account({ policies: [{ id: "p1", application_id: "app-1" }], rules: { p1: [{ permission_set_names: ["AllProductsFullAccess"], organization_id: "org-1" }] } }));
  k = await keyReadiness(account({ policies: [{ id: "p1", application_id: "app-1" }], rules: { p1: [{ permission_set_names: ["AllProductsFullAccess"], organization_id: "org-1" }] } }), needs, "sheet#rights");
  check("un jeu qui couvre toutes les ressources couvre ceux des produits, jamais ceux de l'organisation", rights.readable && k.missing.length === 2 && k.missing.every((m) => /organisation/.test(m)), JSON.stringify(k.missing));

  // The modules that share the account's key: each one's status reads the key's rights.
  {
    const APP = "11111111-1111-4111-8111-111111111111";
    const ORG = "22222222-2222-4222-8222-222222222222";
    const POLICY = "33333333-3333-4333-8333-333333333333";
    const fetchWith = (sets, seen) => async (url) => {
      const u = new URL(String(url));
      seen.push(u.pathname);
      const json = (body) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
      if (/\/iam\/v1alpha1\/api-keys\//.test(u.pathname)) return json({ application_id: APP, default_project_id: null });
      if (u.pathname.endsWith(`/applications/${APP}`)) return json({ id: APP, name: "hypervibe", organization_id: ORG });
      if (u.pathname.endsWith("/iam/v1alpha1/policies")) return json({ policies: [{ id: POLICY, application_id: APP }], total_count: 1 });
      if (u.pathname.endsWith("/iam/v1alpha1/rules")) return json({ rules: [{ permission_set_names: sets, organization_id: ORG }], total_count: 1 });
      return { ok: false, status: 404, text: async () => JSON.stringify({ message: "not found" }) };
    };
    const hostModule = await load("host/providers/scaleway/index.mjs");
    const { openHost } = await load("host/host.mjs");
    // A stand-in pair, assembled here: nothing that looks like a provider's key is written.
    const credential = () => ({ accessKeyId: ["stand", "in", "access"].join("-"), secretKey: ["stand", "in", "secret"].join("-") });
    const folder = join(WORK, "no-project");
    mkdirSync(folder, { recursive: true });
    let seen = [];
    let st = await openHost({ projectDir: folder, module: hostModule, options: { retryDelays: [0] }, credential, fetchImpl: fetchWith(["ContainersFullAccess", "SecretManagerFullAccess", "ProjectManager", "IAMManager", "ServerlessJobsFullAccess"], seen) });
    let s = await st.module.status();
    check("hébergeur de la pile européenne : `status` lit les droits de la clé et nomme le jeu qui manque, avec la section qui l'ajoute", s.signedIn === true && s.rightsRead === true && JSON.stringify(s.missing) === JSON.stringify(["ContainerRegistryFullAccess (on all Projects)"]) && /SETUP\.md#rights$/.test(s.procedure ?? "") && seen.some((p) => p.endsWith("/iam/v1alpha1/rules")), JSON.stringify(s));
    seen = [];
    st = await openHost({ projectDir: folder, module: hostModule, options: { retryDelays: [0] }, credential, fetchImpl: fetchWith(["ContainersFullAccess", "ContainerRegistryFullAccess", "SecretManagerFullAccess", "ProjectManager", "IAMManager", "ServerlessJobsFullAccess"], seen) });
    s = await st.module.status();
    // Décision du 20/11/2026 : dans le harnais de la personne, l'hébergeur construit le site par une
    // tâche à lui, lancée du poste. Sa clé doit donc pouvoir la lancer ; celle d'une organisation,
    // dont les projets passent par l'intégration continue de la forge, n'en a pas besoin.
    const sansTache = ["ContainersFullAccess", "ContainerRegistryFullAccess", "SecretManagerFullAccess", "ProjectManager", "IAMManager"];
    const perso = await (await openHost({ projectDir: folder, module: hostModule, options: { retryDelays: [0] }, credential, fetchImpl: fetchWith(sansTache, []) })).module.status();
    const orga = await (await openHost({ projectDir: folder, module: hostModule, options: { retryDelays: [0] }, credential, ownMachine: false, fetchImpl: fetchWith(sansTache, []) })).module.status();
    check("... le droit de lancer la tâche de construction est demandé à la clé de la personne, pas à celle d'une organisation", JSON.stringify(perso.missing) === JSON.stringify(["ServerlessJobsFullAccess (on all Projects)"]) && orga.missing.length === 0, JSON.stringify({ perso: perso.missing, orga: orga.missing }));
    check("... et rien ne manque quand la clé a tout", s.signedIn === true && s.missing.length === 0 && s.untried.length === 0 && s.procedure === undefined, JSON.stringify(s));
    // What the provider says of the key itself: refused (401), short of rights (403), or nothing at
    // all (a network down, a server in trouble), three answers that must never be one another.
    const answering = (status) => async () => ({ ok: false, status, text: async () => JSON.stringify({ message: "x" }) });
    const statusWith = async (fetchImpl) => (await openHost({ projectDir: folder, module: hostModule, options: { retryDelays: [0] }, credential, fetchImpl })).module.status().then((v) => v, (e) => ({ threw: e.message }));
    s = await statusWith(answering(401));
    check("clé refusée par le fournisseur (401) : `keyRefused`, avec la section qui la refait", s.signedIn === false && s.keyRefused === true && /SETUP\.md#key-renew$/.test(s.procedure ?? ""), JSON.stringify(s));
    s = await statusWith(answering(403));
    check("... sans le droit de se lire elle-même (403) : des droits à ajouter, pas une clé à refaire", s.reason === "rights" && s.keyRefused === undefined && s.missing?.length === 1 && /SETUP\.md#rights$/.test(s.procedure ?? ""), JSON.stringify(s));
    const troubles = [await statusWith(answering(500)), await statusWith(async () => { throw new Error("ECONNRESET"); })];
    check("... un serveur en erreur ou un réseau en panne : une erreur, rien n'est dit de la clé", troubles.every((x) => x.threw && x.keyRefused === undefined), JSON.stringify(troubles));
    const inner = fetchWith(sansTache, []);
    s = await statusWith(async (url, o) => (/\/api-keys\//.test(String(url)) ? { ok: true, status: 200, text: async () => JSON.stringify({ application_id: APP, expires_at: "2027-11-23T00:00:00Z" }) } : inner(url, o)));
    check("... et le jour où elle s'arrête est lu", s.signedIn === true && s.keyExpiresAt === "2027-11-23T00:00:00Z", JSON.stringify(s));
    for (const rel of ["storage/providers/s3/index.mjs", "db/providers/postgres/index.mjs", "clock/providers/scaleway-jobs/index.mjs"]) {
      const source = readFileSync(join(SCRIPTS, rel), "utf8");
      const status = source.slice(source.indexOf("export async function status()"));
      check(`${rel.split("/").slice(0, 3).join("/")} : son \`status\` lit les droits de la clé (keyReadiness), et ses besoins nomment les jeux de permissions`, /keyReadiness\(/.test(status.slice(0, status.indexOf("\nexport ", 10))) && /procedure: `\$\{SETUP\}#rights`/.test(source));
    }
  }

  // ── 5. the skill: an orchestrator ───────────────────────────────────────────
  console.log("\n── /start-hypervibe-code : un orchestrateur ──");
  const skill = read("skills/start-hypervibe-code/SKILL.md");
  const lines = skill.split(/\r?\n/).length;
  check("/start-hypervibe-code est nettement plus court (848 lignes avant la refonte)", lines <= 450, `${lines} lignes`);
  const words = new Set();
  for (const capability of Object.keys(CAPABILITIES)) {
    const dir = join(SCRIPTS, capability, "providers");
    for (const name of existsSync(dir) ? readdirSync(dir) : []) {
      if (!existsSync(join(dir, name, "index.mjs")) || Object.keys(CAPABILITIES).includes(name)) continue;
      const mod = await load(`${capability}/providers/${name}/index.mjs`);
      // A product's name may carry the common noun of what it does ("Serverless Containers",
      // "Object Storage", "Transactional Email" since 26/11/2026): that word names no provider, and
      // /start-hypervibe-code says it of every stack (an email service).
      for (const w of [name, ...String(mod.meta?.displayName ?? "").split(/[^A-Za-z0-9]+/)]) if (w.length >= 5 && !/^(?:serverless|containers|database|object|storage|workers|squarespace|email)$/i.test(w)) words.add(w.toLowerCase());
    }
  }
  // An address a tool is downloaded from is not a service of the stack: left out of the search.
  const prose = skill.replace(/https?:\/\/\S+/g, "");
  const named = [...words].filter((w) => new RegExp(`\\b${w.replace(/[^a-z0-9]/g, ".")}\\b`, "i").test(prose));
  check(`/start-hypervibe-code ne nomme aucun fournisseur (${words.size} noms de modules et de services cherchés)`, words.size > 20 && named.length === 0, named.join(", "));
  check("/start-hypervibe-code demande où en est la pile par UNE commande, et ce qu'il faut préparer par une autre, avant de rien demander", /stack\/readiness\.mjs" plan/.test(skill) && /stack\/readiness\.mjs" check/.test(skill) && skill.indexOf('readiness.mjs" plan') < skill.indexOf("## Step 6"));
  check("... dit le coût avec sa date, jamais de mémoire, et un service sans plan gratuit avant de rien demander", /never a price from memory/.test(skill) && /no free plan is said so plainly, here, before anything is asked/.test(skill));
  check("... ne conclut que sur la réponse de la vérification, et reprend sans rien redemander", /conclude only from its answer/.test(skill) && /Never ask again for what the check says is ready/.test(skill));
  check("... n'appelle rien qui tourne sur Node avant que Node soit installé (contrôle du plugin, écriture de la pile)", skill.indexOf("winget install OpenJS.NodeJS.LTS") > 0 && skill.indexOf("plugin-check.mjs") > skill.indexOf("winget install OpenJS.NodeJS.LTS") && skill.indexOf("preset.mjs\" apply") > skill.indexOf("brew install node git") && skill.indexOf("repair-admin-gate.mjs\" --scan") > skill.indexOf("brew install node git"));
  check("... une pile demandée n'est jamais sautée faute de Node", /never skipped: without it the machine would stay on the default stack without a word/.test(skill));
  check("... ne valide plus une clé partagée par la façade d'une seule capacité, ni la base par la présence d'un élément du coffre", !/account-keys\.mjs" --no-project --for dns,storage,clock/.test(skill) && !/is already in your vault"\* and move on to Step 8/.test(read("scripts/db/START.md")) && /Never by the presence of an item in the vault/.test(read("scripts/db/START.md")));
  const stackSheet = read("scripts/stack/START.md");
  check("la fiche de la pile : une clé se fait UNE fois pour tout ce qu'elle sert, et rien n'est remis à un script qui ouvre une adresse sans adresse", /--no-project --item <item>/.test(stackSheet) && /never hand words to the script that opens an address/.test(stackSheet) && /as many such keys as it has accounts/.test(stackSheet));
  check("la fiche de l'e-mail : le service de la pile est le choix, aucun autre n'est proposé", /that service IS the choice: ask no question, never offer another one/.test(read("scripts/email/START.md")));
  check("la fiche de l'horloge : l'alerte de stockage n'est annoncée que si la veille le lit vraiment", /with a storage among its `reads`/.test(read("scripts/clock/START.md")) && /say nothing of an alert that will never come/.test(read("scripts/clock/START.md")));
  check("la fiche de la forge : sans instance, expliquer les voies et attendre ; un automatisme impossible bloque quand le site ne se déploie que par lui", /explain them and wait, never stop there/.test(read("scripts/forge/START.md")) && /is \*\*blocking\*\*/.test(read("scripts/forge/START.md")));

  // ── 6. the rest of the journey ──────────────────────────────────────────────
  console.log("\n── Le reste du parcours : /bootstrap, les briques, les pages ──");
  const init = read("scripts/bootstrap-init.mjs");
  const preflight = init.slice(init.indexOf("async function preflight()"), init.indexOf("checkGitIdentity();", init.indexOf("async function preflight()")));
  check("/bootstrap : les droits de la clé de l'hébergeur et la forge qui ne peut rien lancer sont refusés au pré-vol, avant que rien soit créé", /if \(Array\.isArray\(signedIn\.missing\) && signedIn\.missing\.length\) \{\s*fail\(`HOST_KEY_RIGHTS/.test(preflight) && /if \(await throughChain\(\)\) \{[\s\S]*?if \(a\?\.ready === false\) \{\s*fail\(`FORGE_AUTOMATIONS_NOT_READY/.test(preflight) && /Nothing was created/.test(preflight) && preflight.indexOf("HOST_KEY_RIGHTS") > 0 && init.indexOf("HOST_KEY_RIGHTS") < init.indexOf("async function createRepo"));
  check("... un outil manquant dit la commande qui l'installe, plus « Install it and retry »", /TOOL_MISSING/.test(preflight) && /Run \/start/.test(preflight) && !/CLI missing or broken/.test(init));
  const boot = read("skills/bootstrap/SKILL.md");
  check("/bootstrap : le récapitulatif ne porte plus jamais le mot de passe administrateur (ni valeur, ni modèle qui y ressemble, ni fichier à recopier : la personne le choisit dans la fenêtre)", !/The admin password for production is/.test(boot) && !/<generated password>/.test(boot) && !/CREDENTIALS_FILE/.test(boot) && /\*\*4\. Choose your admin password\*\*/.test(boot) && /No password is ever generated for the person, none is written in a file, and none appears in this summary nor anywhere in the conversation/.test(boot));
  check("... la durée de la première phase est lue chez l'hébergeur, et dite AVANT l'attente (15 à 25 minutes quand l'automatisme du dépôt construit le site)", /The honest duration of Phase 1 is read, never assumed/.test(boot) && /said in the message above, before the wait/.test(boot) && /--timeout 1500` instead of 600/.test(boot));
  check("... les refus du pré-vol sont dits (rien n'a été créé, le même nom se réutilise), et le cas du dépôt resté seul n'est plus laissé à découvrir", /`TOOL_MISSING`, `HOST_KEY_RIGHTS` or `FORGE_AUTOMATIONS_NOT_READY` at step `preflight`/.test(boot) && /the same name can be used again/.test(boot) && /Never leave them to find a `REPO_EXISTS` on their own/.test(boot));
  check("... le coût d'une brique payée à l'usage est dit avec la liste des briques, avant qu'elle soit validée", /What it costs, said here, before anything is created/.test(boot) && /`null`: this provider has no free plan/.test(boot));
  // Décision du 20/11/2026 : l'hébergeur qui construit le site lui-même, lancé du poste. Le script
  // ne passe plus par la forge, ne la refuse plus absente, et dit durée, coût, étapes et échec.
  const chain = init.slice(init.indexOf("async function throughChain()"), init.indexOf("const said = (e)"));
  check("/bootstrap : un hébergeur qui construit lui-même ne passe jamais par l'automatisme du dépôt, et la forge qui manque n'est plus un refus", /if \(st\.selfBuilds\) return false;/.test(chain) && /if \(!st\.selfBuilds\) fail\(`The forge could not be opened/.test(preflight) && /if \(!st\.selfBuilds\) fail\(`\$\{fg\.displayName\}: this machine is not signed in/.test(preflight) && /NO_FORGE: \$\{noForge\}/.test(preflight));
  const repo = init.slice(init.indexOf("async function createRepo()"), init.indexOf("async function createRepo()") + 400);
  check("... sans forge, aucun dépôt n'est créé ni poussé, et la bannière de fin le dit", /if \(noForge\) \{\s*log\(`No repository at a forge/.test(repo) && /if \(!noForge\) run\("git push", PROJECT_DIR\);/.test(init) && /this machine's git only \(no forge connected/.test(init));
  const here = init.slice(init.indexOf("async function deployFromHere("), init.indexOf("async function deployThroughChain("));
  check("... la durée et le coût sont dits AVANT la mise en ligne, les étapes pendant, et un échec vient avec la fin de la sortie et le geste suivant", here.indexOf("facts.estimate.measured") > 0 && here.indexOf("facts.cost.perBuild") > 0 && here.indexOf("facts.cost.perBuild") < here.indexOf("st.module.deploy(") && /onProgress: \(line\) => console\.log/.test(here) && /HOST_BUILD_FAILED/.test(here) && /w\.output/.test(here) && /w\.next/.test(here) && /HOST_BUILD_RESIZED/.test(here));
  check("... la skill le suit : durée et coût lus dans `selfBuild`, `NO_FORGE` jamais une erreur, l'échec de construction repris sans relancer le script, et la mise en ligne finale par la commande", /\*\*`selfBuild` present\*\*/.test(boot) && /say what a build costs before the script starts/.test(boot) && /\*\*`NO_FORGE` at step `preflight`\*\* \(a line of the log, never a failure\)/.test(boot) && /\*\*`HOST_BUILD_FAILED` at step `deploySite` or `verifyAutoDeploy`\*\*/.test(boot) && /the push does not deploy/.test(boot) && /host\.mjs" wait --id <id> --timeout 900/.test(boot));
  check("/start-hypervibe-code : là où l'hébergeur construit lui-même, la forge facultative est demandée une fois, avant les outils, par la section de sa question, et aucune autre n'est nommée (18/12/2026)", /`choice: "ask"`/.test(read("skills/start-hypervibe-code/SKILL.md")) && /BEFORE the tools step/.test(read("skills/start-hypervibe-code/SKILL.md")) && /scripts\/stack\/START\.md#forge-choice/.test(read("skills/start-hypervibe-code/SKILL.md")) && /Never name, offer or list any other forge/.test(read("skills/start-hypervibe-code/SKILL.md")) && /\{#forge-choice\}/.test(read("scripts/stack/START.md")) && /Only the code goes there/.test(read("scripts/stack/START.md")) && /a no is respected/.test(read("scripts/stack/START.md")));
  const hostSheet = read("scripts/host/providers/scaleway/SETUP.md");
  check("la fiche de l'hébergeur dit la clé de la tâche (ses trois droits, sa référence, sa durée de vie et son renouvellement) et le repli de mémoire", /\{#build\}/.test(hostSheet) && /`ContainerRegistryFullAccess` \(push the image, read the archive\), `SecretManagerReadOnly` and `SecretManagerSecretAccess`/.test(hostSheet) && /reaches the task by a REFERENCE/.test(hostSheet) && /within 30 days of it makes a new key/.test(hostSheet) && /--renew-build-key/.test(hostSheet) && /started again ONCE with 4 vCPU and 8 GB/.test(hostSheet));
  check("la fiche de la forge dit le cas sans exécuteur et le cas sans forge", /\{#without-runner\}/.test(read("scripts/forge/providers/forgejo/SETUP.md")) && /a first project is created without a repository/.test(read("scripts/forge/providers/forgejo/SETUP.md")));
  const addDb = read("skills/add-db/SKILL.md");
  check("/add-db : une clé présente est interrogée chez le fournisseur avant toute création, et le coût d'une base sans plan gratuit est dit avant", /which says nothing yet of what it may do/.test(addDb) && /db\.mjs" status --project-dir/.test(addDb) && /What it costs, said BEFORE the database is created/.test(addDb) && /never a figure from memory/.test(addDb));
  const addStorage = read("skills/add-storage/SKILL.md");
  check("/add-storage : jamais « Its free plan » sans plan gratuit ; le coût lu dans la fiche, daté, avant le seau", /`freeTier` is `null`/.test(addStorage) && /never write "Its free plan: \.\.\." with nothing behind it/.test(addStorage) && /nothing that is billed is created before the person has heard what it costs/.test(addStorage));
  // The site's own key for its storage, made by the harness (suite du 19/11/2026).
  check("/add-storage : la clé du site faite par le harnais est dite en une ligne, ses valeurs jamais affichées, et rien n'est repoussé quand elle existait déjà", /the key was made for the person, with nothing to click/.test(addStorage) && /the values are never in the answer/.test(addStorage) && /`existing: true` with an empty `written`/.test(addStorage));
  check("... une clé qui a une fin se pose sur l'horloge (rappel `storage-keys`), et sans rappel c'est dit", /"task":"expiry-storage-keys","kind":"expiry"/.test(addStorage) && /"what":"storage-keys"/.test(addStorage) && /nothing will remind you/.test(addStorage));
  check("... un refus « pas bornée » n'est jamais contourné : les seaux sont nommés, la personne décide", /`reason: "not-bounded"`/.test(addStorage) && /Never go on with a key that reaches more than its bucket/.test(addStorage) && /`reason: "not-reaching"`/.test(addStorage) && /`reason: "account-rights"`/.test(addStorage));
  check("... la rotation ne coupe jamais le site : la clé neuve d'abord (--rotate), l'ancienne retirée après la remise en ligne (--retire-old)", /--rotate`, then read the answer as in Step 8/.test(addStorage) && /only then run the same command with `--retire-old`/.test(addStorage));
  check("... le résumé ne porte plus une ligne « Free tier » vide quand le fournisseur n'a pas de plan gratuit", /The "Free tier" line only when `freeTier` is set/.test(addStorage) && /never an empty line/.test(addStorage));
  const s3Sheet = read("scripts/storage/providers/s3/SETUP.md");
  const siteKey = sectionOf(s3Sheet, "scaleway-project-key");
  check("la fiche du stockage : la clé du site est faite par le harnais, les six étapes restent la voie à la main", /In a person's harness, the harness makes it/.test(siteKey) && /\*\*By hand\*\* \(the six steps, when the harness cannot\)/.test(siteKey) && /1\. \*\*Its application\.\*\*/.test(siteKey) && /6\. \*\*The check\.\*\*/.test(siteKey));
  check("... elle dit comment un seau sans règle d'accès en reçoit une, ce que ça change, et que la personne décide", /public <that bucket> --residency <its residency> --off/.test(siteKey) && /Say first what it changes, and let the person decide/.test(siteKey) && /\*\*IAMManager\*\*/.test(siteKey));
  check("... et ce qui n'a pas été prouvé sur un compte réel est marqué", /to read again on an account/.test(siteKey) && /not proved for real yet/.test(siteKey));
  check("/delete-project : la clé du site part avec son seau, et ce qui n'a pas pu partir est dit à la personne", /`siteKeyLeft`, when present, names what could not be removed/.test(read("skills/delete-project/SKILL.md")) && /siteKeyLeft: r\.siteKeyLeft/.test(read("scripts/delete-project/execute-deletions.mjs")));
  check("les pages de /add-storage : le harnais fait les clés du site quand le fournisseur le permet, sans nommer de fournisseur", /Hypervibe les crée lui-même, sans rien vous faire cliquer/.test(read("skills/add-storage/DOC.fr.md")) && /Hypervibe makes them itself, with nothing for you to click/.test(read("skills/add-storage/DOC.md")));
  // The stack without a zone host: a domain's zone stays at its registrar (pile sans hôte de zone (décision du 20/11/2026)).
  {
    const addDomain = read("skills/add-domain/SKILL.md");
    const e = addDomain.slice(addDomain.indexOf("### 3.e - A stack without a zone host"), addDomain.indexOf("## Step 4 - The zone host ready"));
    check("/add-domain, pile sans hôte de zone : dit d'abord que rien ne bouge, et saute les étapes de la bascule (zone, report, DNSSEC, serveurs de noms)", /delegates: "registrar"/.test(e) && /\*\*Steps 4 to 7 do not apply\*\*/.test(e) && /Your domain stays exactly where it is/.test(e) && /Not on a stack without a zone host/.test(addDomain));
    check("... le site est attaché sur www seul, ses enregistrements écrits au registrar par la façade du DNS, sans --replace d'abord", /domain attach "www\.<domain>" --project-dir "<WEB_DIR>"/.test(e) && /never the bare domain/.test(e) && /node "\$DNS" put <domain> --purpose site --project-dir "<WEB_DIR>"/.test(e) && !/put <domain> --replace/.test(e));
    check("... un registrar qui ne se pilote pas : UNE liste prête à recopier, jamais un arrêt sans explication ; une zone servie ailleurs est dite", /\*\*one list\*\*, ready to copy/.test(e) && /byHand: true/.test(e) && /#served-elsewhere/.test(e) && /registrar's keys are not filed yet/.test(e));
    check("... le domaine nu est renvoyé vers www par le registrar (par son API, sinon en une étape), puis vérifié sur le web, et un registrar qui ne répond qu'en http est dit tel quel", /node "\$REGISTRAR" redirect <domain> --to https:\/\/www\.<domain>/.test(e) && /procedure <provider> redirect/.test(e) && /node "\$DNS" apex-redirect <domain>/.test(e) && /`https: false`: the registrar answers the bare domain in http only; say it plainly/.test(e));
    check("... l'adresse du projet est https://www, et recevoir du courrier au domaine est dit comme hors de cette pile, avec quoi faire", /NEXT_PUBLIC_APP_URL=https:\/\/www\.<domain>/.test(e) && /\*\*Step 9 does not apply\*\*: this stack routes no address to a mailbox/.test(e) && /#mail/.test(e));
    const nea = read("skills/new-email-address/SKILL.md");
    check("/new-email-address : sur cette pile, s'arrête à la première étape en disant pourquoi et quoi faire à la place", /\*\*`delegates: "registrar"`\*\* -> this stack has no zone host/.test(nea) && /\*\*Stop here, and say why at once\*\*, never after the next questions/.test(nea) && /you open a mailbox at a mail provider/.test(nea) && nea.indexOf('delegates: "registrar"') < nea.indexOf("## Step 2 - Identify the domain"));
    check("/geo : sans hôte de zone, la lecture des robots d'IA n'est ni une erreur ni un arrêt", /\*\*Exit 6\*\* \(not supported\): the project's stack has no zone host of that kind/.test(read("skills/geo/SKILL.md")) && /Never an error, never a reason to stop/.test(read("skills/geo/SKILL.md")));
    check("la fiche de /start-hypervibe-code : rien à préparer pour le domaine, et aucune clé d'hôte de zone demandée sur cette pile", /Ask for no key of any zone host on this stack/.test(read("scripts/stack/START.md")) && /Your domain names: nothing to prepare/.test(read("scripts/stack/START.md")));
    const startFr = read("skills/start-hypervibe-code/DOC.fr.md");
    const startEn = read("skills/start-hypervibe-code/DOC.md");
    check("les pages de /start-hypervibe-code : plus de compte Cloudflare pour la pile européenne ; le domaine reste au registrar, le site sur www, pas d'adresses redirigées", !/un compte Cloudflare, qui ne sert ici/.test(startFr) && !/a Cloudflare account, used here/.test(startEn) && /il reste chez le registrar où vous l'avez acheté/.test(startFr) && /it stays at the registrar where you bought it/.test(startEn) && /ne redirige pas d'adresses e-mail vers une boîte/.test(startFr) && /does not forward email addresses to a mailbox/.test(startEn));
    check("... les pages de /add-domain et de /new-email-address le disent aussi, dans les deux langues", /votre domaine ne bouge pas\}\}/.test(read("skills/add-domain/DOC.fr.md")) && /your domain does not move\}\}/.test(read("skills/add-domain/DOC.md")) && /Pas sur la pile européenne\}\}/.test(read("skills/new-email-address/DOC.fr.md")) && /Not on the European stack\}\}/.test(read("skills/new-email-address/DOC.md")));
  }
  const addEmail = read("skills/add-email/SKILL.md");
  check("/add-email : UNE question à laquelle la personne peut répondre (la clé faite par elle, limitée à l'envoi quand le tableau de bord le permet), et un autre service dit comme une sortie de la pile", /ask ONE question the person can answer, with the whole picture in it/.test(addEmail) && /another sender leaves that stack/.test(addEmail));
  const upd = read("skills/update-hypervibe-code/SKILL.md");
  check("/update-hypervibe-code : plus deux étapes du même numéro", (upd.match(/^## Step 3c /gm) ?? []).length === 1 && /^## Step 3b bis - Adopt the resource manifest/m.test(upd));
  const opener = read("scripts/open-url.mjs");
  check("open-url : des mots à la place d'une adresse sont refusés en disant quoi faire", /it was given words, not an address/.test(opener) && /Tell the person where to go in words instead/.test(opener));
  const docs = ["skills/start-hypervibe-code/DOC.md", "skills/start-hypervibe-code/DOC.fr.md", "skills/add-db/DOC.md", "skills/add-db/DOC.fr.md", "skills/add-storage/DOC.md", "skills/add-storage/DOC.fr.md", "skills/add-cron/DOC.md", "skills/add-cron/DOC.fr.md"].map(read).join("\n");
  // Decision of 20/11/2026: where the site's host builds the site itself, a push publishes nothing.
  // No skill may assume it does: each one that pushes, redeploys or waits for a deployment asks
  // first how the project goes online (scripts/host/publish.mjs --check), in the same words.
  {
    const skills =readdirSync(join(ROOT, "skills")).filter((n) => existsSync(join(ROOT, "skills", n, "SKILL.md")));
    // The chain a repository deploys through is itself the push path; /save-project only says it never pushes.
    const EXEMPT = new Set(["_setup-ci-deploy", "save-project"]);
    const assume = skills.filter((n) => !EXEMPT.has(n) && /git push|wait-deploy\.mjs|allow-empty -m/.test(read(`skills/${n}/SKILL.md`)) && !/publish\.mjs/.test(read(`skills/${n}/SKILL.md`)));
    check("aucune skill ne suppose qu'un push publie : chacune de celles qui poussent, remettent en ligne ou attendent une mise en ligne demande d'abord comment le projet est mis en ligne (publish.mjs)", assume.length === 0, assume.join(", "));
    const SAME = "**How this project goes online is asked first, never assumed**";
    const carriers = ["add-cron", "update-hypervibe-code", "_push-env-vars", "rotate-secret", "add-email", "add-stripe", "add-domain"];
    const without = carriers.filter((n) => !read(`skills/${n}/SKILL.md`).includes(SAME) || !/publish\.mjs" --check --project-dir/.test(read(`skills/${n}/SKILL.md`)) || !/follow that answer's `do`/.test(read(`skills/${n}/SKILL.md`)));
    check("... dans les mêmes mots partout, et le détail n'est écrit qu'une fois, dans la réponse du script (`do`)", without.length === 0 && ["add-db", "add-storage", "clean"].every((n) => /publish\.mjs" --check --project-dir/.test(read(`skills/${n}/SKILL.md`))), without.join(", "));
    check("... le mot de passe administrateur choisi en fin de /bootstrap, et celui de /add-auth, repassent par le même geste", /scripts\/host\/publish\.mjs" --project-dir "<WEB_DIR>"/.test(read("skills/bootstrap/SKILL.md")) && /which waits too/.test(read("skills/bootstrap/SKILL.md")) && /publish\.mjs --check/.test(read("skills/_setup-auth-admin/SKILL.md")));
    const collab = read("skills/add-collab/SKILL.md");
    check("/add-collab, site construit chez son hébergeur : dit AVANT de rien changer ce qu'un collaborateur peut faire (pousser du code, pas publier), s'arrête sans dépôt, et ne lance la chaîne que si la forge peut construire", /## Step 0 - A site built at its host/.test(collab) && collab.indexOf("## Step 0") < collab.indexOf("## Step 1") && /must never be given it/.test(collab) && /change nothing, and stop/.test(collab) && /never invoke `_setup-ci-deploy`/.test(collab) && /automations\.ready: false/.test(collab) && /They cannot put the site online/.test(collab));
    check("/delete-project : ce que la suppression d'un site laisse chez son hébergeur est dit (quoi, pourquoi, ce que ça coûte, comment l'enlever), jamais comme un échec", /may carry `remains`/.test(read("skills/delete-project/SKILL.md")) && /Never as a failure, and never left out/.test(read("skills/delete-project/SKILL.md")) && /Array\.isArray\(r\.remains\)/.test(read("scripts/delete-project/execute-deletions.mjs")));
    check("... et aucune de ces skills ne nomme l'hébergeur : ce qui reste est écrit par son module", !/Scaleway/.test(read("skills/delete-project/SKILL.md")) && !/Scaleway/.test(collab));
  }
  check("les pages : la pile européenne et ce qu'elle demande sont dits ; plus de gratuité promise à tous, plus de fournisseur par défaut dit comme le seul", /pile=euro/.test(read("skills/start-hypervibe-code/DOC.fr.md")) && !/Forgejo/.test(read("skills/start-hypervibe-code/DOC.fr.md")) && /pas de plan gratuit/.test(read("skills/add-db/DOC.fr.md")) && /no free plan/.test(read("skills/add-db/DOC.md")) && !/Création du projet Neon|Neon project creation|zero cost when idle|zéro coût supplémentaire|zero extra cost/.test(docs));
  check("... sans le jargon relevé à la relecture (driver, edge computing, Scaffolding, SDK, helpers, Push des variables, endpoint, kebab-case, reset des tables, uploader)", !/\bdriver\b|edge[- ]computing|Scaffolding|\bSDK\b|\bhelpers\b|Push des variables|\bendpoint\b|kebab-case|reset des tables|\buploader\b/i.test(docs));
  check("... la page de /delete-project dit que la suppression du dépôt dépend de la forge", /une forge installée sur votre propre instance vous laisse ce geste/.test(read("skills/delete-project/DOC.fr.md")) && /a forge on an instance of your own leaves that gesture to you/.test(read("skills/delete-project/DOC.md")));
} finally {
  if (savedHome === undefined) delete process.env.HYPERVIBE_STACK_HOME;
  else process.env.HYPERVIBE_STACK_HOME = savedHome;
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} vérifications`);
if (failures) process.exit(1);
