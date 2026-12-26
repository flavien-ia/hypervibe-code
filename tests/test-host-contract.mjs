#!/usr/bin/env node
// test-host-contract.mjs - The host capability (the site): its modules, its facade, and where
// this harness keeps the host's credential.
//
// Every module under scripts/host/providers/ goes through the conformance check of
// scripts/host/contract.mjs. The facade is then run end to end on the module of today's stack,
// against an in-memory copy of its provider's API (fixtures/fake-vercel.mjs): nothing here
// reaches a real account, and nothing reads or runs the command line of this machine. The ten
// rules of the contract have their checks, marked (rule N).

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startSkillDir } from "./_start-texts.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const WORK = mkdtempSync(join(tmpdir(), "hv-host-"));
// Never the machine's own stack manifest: the host resolves to today's fallback.
process.env.HYPERVIBE_STACK_HOME = join(WORK, "home");
delete process.env.HYPERVIBE_STACK_HOST;

const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const { EXIT, assertModule } = await load("stack/contract.mjs");
const { MANAGEMENT } = await load("host/contract.mjs");
const host = await load("host/host.mjs");
const creds = await load("host/credentials.mjs");
const vercel = await load("host/providers/vercel/index.mjs");
// The harness this recette runs in: each one keeps and reaches the credential its own way.
// Le nom du dossier du harnais dans la couture : le manifeste d'un harnais d'organisation porte hypervibe-code-enterprise-<h> depuis la 3.5.0.
const HARNESS = JSON.parse(readFileSync(join(SCRIPTS, "..", ".claude-plugin", "plugin.json"), "utf8")).name.replace(/^hypervibe-code-enterprise-/, "hypervibe-enterprise-").replace(/^hypervibe-code$/, "hypervibe");
const { fakeVercel } = await import(pathToFileURL(join(HERE, "fixtures", "fake-vercel.mjs")).href);

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}
async function rejects(promise) {
  try {
    await promise;
    return null;
  } catch (e) {
    return e;
  }
}
let n = 0;
function project(files = {}) {
  n += 1;
  const dir = join(WORK, `projet-${n}`);
  mkdirSync(dir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), typeof content === "string" ? content : JSON.stringify(content, null, 2));
  }
  return dir;
}
const manifest = (resources) => ({ ".hypervibe/resources.json": { version: 1, resources } });
const TOKEN = "vercel-recette-token";
const OPTS = { noLocalCli: true, pollSeconds: 0, retryDelays: [0] };
const TEAMS = [
  { id: "team_a", slug: "equipe-a", name: "Équipe A", plan: "hobby" },
  { id: "team_b", slug: "equipe-b", name: "Équipe B", plan: "pro" },
];

/** The facade's command line, in-process, on the fake. */
function cli(v, argv, { dir, stdin, options = {}, writeVault } = {}) {
  return host.runCli([...argv, ...(dir ? ["--project-dir", dir] : [])], {
    module: vercel,
    options: { ...OPTS, ...options },
    credential: () => TOKEN,
    fetchImpl: v.fetch,
    ...(stdin !== undefined ? { stdin } : {}),
    ...(writeVault ? { writeVault } : {}),
  });
}
/** The module alone, configured on the fake. */
function direct(v, options = {}) {
  vercel.configure({ credential: () => TOKEN, options: { ...OPTS, ...options }, projectDir: WORK, fetchImpl: v.fetch });
  return vercel;
}

try {
  // ── 0. The contract and its modules ───────────────────────────────────────
  {
    const dir = join(SCRIPTS, "host", "providers");
    const modules = readdirSync(dir).filter((d) => existsSync(join(dir, d, "index.mjs")));
    for (const name of modules) {
      const mod = await import(pathToFileURL(join(dir, name, "index.mjs")).href);
      const problems = assertModule(mod, MANAGEMENT);
      check(`the ${name} module keeps the host contract`, problems.length === 0, problems.join("; "));
      check(`... and says how it builds, which previews it has and how narrow a CI's key can be`, ["source", "image"].includes(mod.meta.build) && ["native", "per-branch", "none"].includes(mod.meta.previews) && ["project", "account"].includes(mod.meta.narrowestAccess));
    }
    // The contract is the frozen one (30/09/2026, lot 5, step 6): a verb or a list changes only by
    // a decision written in the plan, with every module and this recette in the same change.
    // previewAccess: amended 02/12/2026 (Enterprise 2.5.16, who may open a site's previews).
    // aiCrawlers: amended 05/12/2026 (corrective 3.4.38, whether the host's firewall turns AI robots away).
    // removeEmptyScope: amended 08/12/2026 (3.5.0, the project's envelope at the host removed once empty,
    // by the deletion of a whole project: without a database nobody removed it).
    const FROZEN = {
      optional: ["readVars", "listPreviews", "deletePreview", "previewAccess", "aiCrawlers", "attachDomain", "domainStatus", "logs", "alwaysOn", "scope", "projectAccess", "removeProjectAccess", "pipeline", "connectRepository", "repositoryApp", "disconnectRepository", "dashboard", "linkFolder", "detachDomain", "removeEmptyScope"],
      environments: ["production", "preview", "development"],
      ciSecrets: { token: "HOST_TOKEN", space: "HOST_SPACE", site: "HOST_SITE" },
      ciScript: "host-ci.mjs",
      manifestKind: "host-app",
      // signInAddress: amended 20/11/2026 (the sign-in answered 500 on every host but the default one).
      implicit: ["https", "previewsNoindex", "signInAddress"],
    };
    const hc = await load("host/contract.mjs");
    check("the contract is the frozen one: its optional verbs, its environments, the CI's script and secrets, the manifest kind, what a host does by itself", JSON.stringify([...MANAGEMENT.optional]) === JSON.stringify(FROZEN.optional) && JSON.stringify([...hc.ENVIRONMENTS]) === JSON.stringify(FROZEN.environments) && JSON.stringify({ ...hc.CI_SECRETS }) === JSON.stringify(FROZEN.ciSecrets) && hc.CI_SCRIPT === FROZEN.ciScript && hc.MANIFEST_KIND === FROZEN.manifestKind && JSON.stringify(Object.keys(hc.IMPLICIT)) === JSON.stringify(FROZEN.implicit), JSON.stringify([...MANAGEMENT.optional]));
    // Decision 2 of the pass before lot 9 (20/10/2026): a status may complete an attachment the host
    // makes only once the record is in place, said in the frozen contract by a dated amendment.
    const contractText = readFileSync(join(SCRIPTS, "host", "contract.mjs"), "utf8");
    check("the contract says its amendment of 23/10/2026 (decision 2): a status may complete an attachment, so never with a person's own key", /^\/\/ on 23\/10\/2026 \(decision 2 of the pass before lot 9, granted by the author on 20\/10\/2026\): a status$/m.test(contractText) && /A status may complete an attachment \(amended 23\/10\/2026, decision 2 of the pass before/.test(contractText) && /never made with the key of a person's own account/.test(contractText));
    const { costProblems } = await load("stack/contract.mjs");
    for (const name of readdirSync(dir).filter((n) => existsSync(join(dir, n, "index.mjs")))) {
      const mod = await import(pathToFileURL(join(dir, name, "index.mjs")).href);
      const costs = costProblems(mod.meta.costs);
      check(`the ${name} module says what it costs, dated and sourced (the configurator totals a stack from it)`, costs.length === 0, costs.join("; "));
      const optionVerbs = (mod.meta.costs?.options ?? []).map((o) => o.verb).filter(Boolean);
      check(`... each paid option names a verb the module has`, optionVerbs.every((v) => typeof mod[v] === "function"), optionVerbs.join(","));
      const implicit = mod.meta.implicit ?? {};
      check(`... and what it does by itself: every entry of IMPLICIT answered, host or project`, JSON.stringify(Object.keys(implicit).sort()) === JSON.stringify(Object.keys(hc.IMPLICIT).sort()) && Object.values(implicit).every((v) => v === "host" || v === "project"), JSON.stringify(implicit));
      // A module that needs the facade's configuration first (Vercel's reads the manifest's region)
      // is configured on the fake.
      if (name === "vercel") direct(fakeVercel({ teams: TEAMS }));
      const nc = mod.runtime({ pipeline: true }).nextConfig ?? {};
      check(`... a preview the project must keep out of search engines is asked of its configuration, and only then`, (implicit.previewsNoindex === "project") === Boolean(nc.noindexWhenEnv), JSON.stringify(nc));
    }
    const missing = costProblems(undefined);
    const wrong = costProblems({ checked: "hier", source: "http://x", free: "", billedWhen: [], prices: [{ item: "x", amount: "20", currency: "euros", per: "" }] });
    check("... a declaration without its date, its source, its free part or its figures is refused", missing.length === 1 && wrong.length >= 6, wrong.join("; "));
    const wanted = ["regions", "createApp", "findApp", "listApps", "setVars", "listVars", "removeVars", "deploy", "waitFor", "address", "ownsAddress", "runtime", "limits", "suspendApp", "destroyApp"];
    check("the contract carries the required verbs decided on 27/09/2026 (ownsAddress included)", JSON.stringify([...MANAGEMENT.required]) === JSON.stringify(wanted), MANAGEMENT.required.join(","));
    const neutral = ["host/host.mjs", "host/contract.mjs", "host/credentials.mjs"].map((f) => readFileSync(join(SCRIPTS, f), "utf8")).join("\n");
    check("the facade, the contract and the credential never name a provider", !/vercel|render\.com|scaleway|netlify|github/i.test(neutral));
    const source = readFileSync(join(SCRIPTS, "host", "providers", "vercel", "index.mjs"), "utf8");
    // Every procedure the module points at is a section of its setup sheet.
    for (const name of modules) {
      const code = readFileSync(join(dir, name, "index.mjs"), "utf8");
      const sheet = existsSync(join(dir, name, "SETUP.md")) ? readFileSync(join(dir, name, "SETUP.md"), "utf8") : "";
      const anchors = [...code.matchAll(/SETUP\}#([a-z0-9-]+)/g)].map((m) => m[1]);
      const missing = [...new Set(anchors)].filter((a) => !sheet.includes(`{#${a}}`));
      check(`every procedure the ${name} module points at is a section of its setup sheet`, anchors.length > 0 && missing.length === 0, missing.join(", "));
    }
    check("the module writes no address of the host by hand: the DNS records come from its API (rule 5)", !/76\.76\.21\.21|cname\.vercel-dns\.com/.test(source));
  }

  {
    // A flag and its value are two words, and a flag is never another flag's value: read as they
    // were, `--environment=preview` deployed to production. Refused before anything is opened.
    const a = await host.runCli(["deploy", "--environment=preview", "--ref", "main"]);
    check("a flag written with = is refused, nothing runs (--environment=preview went to production)", a.code === EXIT.ERROR && /two words/.test(a.out.error ?? ""), JSON.stringify(a.out));
    const b = await host.runCli(["deploy", "--ref", "--environment", "preview"]);
    check("... and so is a flag given as another flag's value", b.code === EXIT.ERROR && /takes a value, and/.test(b.out.error ?? ""), JSON.stringify(b.out));
    const c = await host.runCli(["always-on", "--on=true"]);
    check("... and a flag that takes no value, given one", c.code === EXIT.ERROR && /takes no value/.test(c.out.error ?? ""), JSON.stringify(c.out));
  }

  // ── 1. Where the person's harness finds the credential ────────────────────
  if (creds.REACHES_HOST === "forge") {
    // ── 1°. An organisation's collaborator: no key of the host at all ─────────────
    const nothing = await rejects(Promise.resolve().then(() => creds.managementCredential(vercel.meta.secret)()));
    check("the collaborator's harness holds no key of the host: asked for one, it says why (7)", nothing?.code === EXIT.NOT_CONFIGURED && /automations/.test(nothing.message) && creds.LOCAL_SIGN_IN === false && creds.KEPT_IN === "nowhere", nothing?.message);
    const dir = project(manifest([{ kind: "host-app", name: "equipe", id: "prj_equipe", provider: "vercel", scope: "team_a", region: "cdg1" }]));
    const admin = await host.runCli(["create", "--name", "x", "--project-dir", dir]);
    check("... what needs the organisation's key is the administrator's, said with the command (6)", admin.code === EXIT.UNSUPPORTED && /\/new-project/.test(admin.out.error ?? ""), JSON.stringify(admin.out));
    const deploy = await host.runCli(["deploy", "--ref", "main", "--project-dir", dir]);
    check("... deploying is pushing: the repository's automations deploy (6)", deploy.code === EXIT.UNSUPPORTED && /push/.test(deploy.out.error ?? ""));
    const rt = await host.runCli(["runtime", "--project-dir", dir]);
    const vj = JSON.parse(rt.out.files?.[0]?.content ?? "{}");
    check("... its project's files come from the module: the region recorded, the host's own deployments off (rule 1)", rt.code === 0 && rt.out.reaches === "forge" && vj.regions?.[0] === "cdg1" && vj.git?.deploymentEnabled === false, JSON.stringify(rt.out));
    const found = await host.runCli(["find", "--project-dir", dir]);
    check("... the site is the one its manifest records, without asking the host", found.code === 0 && found.out.app?.id === "prj_equipe" && found.out.from === "manifest");
    const req = await host.runCli(["requirements", "--project-dir", dir]);
    check("... and what it needs is the forge's command line, never a key of the host", req.code === 0 && req.out.credential === null && req.out.vaultWindow === null && req.out.clis?.some((c) => c.name === "gh"));
    // This machine cannot read the site at the host: without a region in the manifest, the privacy
    // entry says it is not recorded, never the module's default (final review, 3.7).
    const unrecorded = project(manifest([{ kind: "host-app", name: "equipe", id: "prj_equipe", provider: "vercel", scope: "team_a" }]));
    const sub = await host.runCli(["subprocessor", "--project-dir", unrecorded]);
    const collabLines = await host.runCli(["rules", "--project-dir", unrecorded]);
    check("... a module's lines through the forge too: under their own key, never spread (3.21)", collabLines.code === 0 && Array.isArray(collabLines.out.rules) && !("0" in collabLines.out), JSON.stringify(collabLines.out));
    check("... a privacy entry without a region recorded: not recorded, said so, never the module's default (3.7)", sub.code === 0 && sub.out.region === null && sub.out.regionSource === null && /\(région non consignée\)/.test(sub.out.entry?.purpose ?? "") && !/Frankfurt/.test(JSON.stringify(sub.out.entry ?? {})), JSON.stringify(sub.out).slice(0, 300));
  } else if (creds.LOCAL_SIGN_IN !== false) {
    const secret = vercel.meta.secret;
    let vaultReads = 0;
    const vault = (value) => () => {
      vaultReads += 1;
      if (value instanceof Error) throw value;
      return value;
    };
    const coded = (code) => Object.assign(new Error("vault"), { code });
    const envFirst = creds.managementCredential(secret, { env: { VERCEL_TOKEN: "t-env" }, localLogin: () => "t-login", readVault: vault("t-vault") });
    check("an explicit token in the environment comes first", envFirst() === "t-env" && vaultReads === 0);
    const login = creds.managementCredential(secret, { env: {}, localLogin: () => "t-login", readVault: vault("t-vault") });
    check("then the sign-in of this machine, and the vault is not even opened", login() === "t-login" && vaultReads === 0);
    const fromVault = creds.managementCredential(secret, { env: {}, localLogin: () => null, readVault: vault("t-vault") });
    check("the vault last, when nothing else holds it", fromVault() === "t-vault" && vaultReads === 1);
    const closed = await rejects(Promise.resolve().then(() => creds.managementCredential(secret, { env: {}, localLogin: () => null, readVault: vault(coded(EXIT.LOCKED)) })()));
    check("a closed vault, once reached, is said as such (code 2)", closed?.code === EXIT.LOCKED && /Sign in, or open the vault/.test(closed.message), closed?.message);
    const nowhere = await rejects(Promise.resolve().then(() => creds.managementCredential(secret, { env: {}, localLogin: () => null, readVault: vault(coded(EXIT.NOT_FOUND)) })()));
    check("found nowhere: not set up (code 7), naming where it was looked for", nowhere?.code === EXIT.NOT_CONFIGURED && /environment/.test(nowhere.message) && /vault/.test(nowhere.message));
    let current = "t-old";
    const refreshable = creds.managementCredential(secret, { env: {}, localLogin: () => current, readVault: vault("x") });
    const first = refreshable();
    current = "t-new";
    const cached = refreshable();
    refreshable.reset();
    check("read once, and read again after a reset (a refreshed sign-in)", first === "t-old" && cached === "t-old" && refreshable() === "t-new");
  } else {
    // ── 1'. The organisation's administrator: the token the dashboard hands over, then the
    //        vault; never the module's own names, never the sign-in of this machine ─────────
    const secret = vercel.meta.secret;
    let vaultReads = 0;
    const vault = (value) => () => {
      vaultReads += 1;
      if (value instanceof Error) throw value;
      return value;
    };
    const coded = (code) => Object.assign(new Error("vault"), { code });
    const handed = creds.managementCredential(secret, { env: { HV_VERCEL_TOKEN: "t-tableau", VERCEL_TOKEN: "t-env" }, readVault: vault("t-vault") });
    check("the token the dashboard hands over comes first", handed() === "t-tableau" && vaultReads === 0);
    // Decision 7 of the final review (20/10/2026): a personal token left on this machine under the
    // module's own name acted for the organisation, and /start-hypervibe-code took it for the organisation's.
    const envOnly = creds.managementCredential(secret, { env: { VERCEL_TOKEN: "t-env" }, readVault: vault("t-vault") });
    check("a token under the module's own name, left on this machine, never stands for the organisation's: the vault's", envOnly() === "t-vault" && vaultReads === 1);
    const envNotInVault = await rejects(Promise.resolve().then(() => creds.managementCredential(secret, { env: { VERCEL_TOKEN: "t-env" }, readVault: vault(coded(EXIT.NOT_FOUND)) })()));
    check("... not even when the vault lacks it: not set up (7)", envNotInVault?.code === EXIT.NOT_CONFIGURED, envNotInVault?.message);
    let asked = 0;
    const noLogin = creds.managementCredential(secret, { env: {}, localLogin: () => { asked += 1; return "t-login"; }, readVault: vault("t-vault") });
    check("never the sign-in of this machine: the organisation's token comes from the vault", noLogin() === "t-vault" && asked === 0 && creds.LOCAL_SIGN_IN === false);
    const closed = await rejects(Promise.resolve().then(() => creds.managementCredential(secret, { env: {}, readVault: vault(coded(EXIT.LOCKED)) })()));
    check("a closed vault is said as such (code 2)", closed?.code === EXIT.LOCKED && /Open the vault/.test(closed.message), closed?.message);
    const nowhere = await rejects(Promise.resolve().then(() => creds.managementCredential(secret, { env: {}, readVault: vault(coded(EXIT.NOT_FOUND)) })()));
    check("found nowhere: not set up (code 7), pointing at /start-hypervibe-code", nowhere?.code === EXIT.NOT_CONFIGURED && /start/.test(nowhere.message));
    let spaceReads = 0;
    const opts = creds.hostOptions(secret, { env: {}, readVault: (item, field) => { spaceReads += 1; return field === secret.spaceField ? "team_b" : ""; } });
    check("the administrator's harness never reads the command line of this machine", opts.noLocalCli === true);
    check("... and reads the organisation's space only when a verb asks for it", spaceReads === 0 && opts.defaultScope() === "team_b" && spaceReads === 1 && opts.defaultScopeSource === "the organisation");
    const fromDashboard = creds.hostOptions(secret, { env: { HV_VERCEL_TEAM: "team_a" }, readVault: () => { throw new Error("the vault must not be read"); } });
    check("... the team the dashboard hands over first", fromDashboard.defaultScope() === "team_a");
    let attempts = 0;
    const flaky = creds.hostOptions(secret, { env: {}, readVault: (item, field) => { attempts += 1; if (attempts === 1) throw coded(EXIT.LOCKED); return field === secret.spaceField ? "team_b" : ""; } });
    const firstTry = await rejects(Promise.resolve().then(() => flaky.defaultScope()));
    check("a closed vault is said again at the next call, never remembered as no space", firstTry?.code === EXIT.LOCKED && flaky.defaultScope() === "team_b", firstTry?.message);
    const down = creds.handDown(secret, { env: {}, readVault: (item, field) => (field === secret.field ? "t-coffre" : field === secret.spaceField ? "team_b" : "") });
    check("the dashboard hands the token and the space down, under the names read first", down.HV_VERCEL_TOKEN === "t-coffre" && down.HV_VERCEL_TEAM === "team_b" && Object.keys(down).length === 2, JSON.stringify(Object.keys(down)));
    const none = creds.handDown(secret, { env: {}, readVault: vault(coded(EXIT.NOT_FOUND)) });
    check("... nothing when the token is not set up: its panels say so", Object.keys(none).length === 0);
    const shut = await rejects(Promise.resolve().then(() => creds.handDown(secret, { env: {}, readVault: vault(coded(EXIT.LOCKED)) })));
    check("... and a closed vault stops the dashboard: it is not \"absent\"", shut?.code === EXIT.LOCKED);
  }

  // ── 1''. The space a harness gives, behind the one the manifest names ──────
  {
    const v = fakeVercel({ teams: TEAMS });
    const given = await direct(v, { defaultScope: () => "team_b", defaultScopeSource: "the organisation" }).scope();
    check("a harness's default space is the one acted in, named after it", given.chosen === true && given.id === "team_b" && given.source === "the organisation", JSON.stringify({ id: given.id, source: given.source }));
    const both = await direct(v, { scope: "team_a", defaultScope: () => "team_b" }).scope();
    check("... behind the space the manifest names", both.id === "team_a" && both.source === "manifest");
    const wrong = await rejects(direct(v, { defaultScope: () => "team_zz", defaultScopeSource: "the organisation" }).scope());
    check("... and a space the token does not see is refused, never replaced by another", wrong?.code === EXIT.ERROR && /team_zz/.test(wrong.message));
  }

  // ── 2. Finding sites: absent only after every lookup answered (rule 4, rule 5) ─
  {
    const v = fakeVercel({ teams: TEAMS, pageSize: 2 });
    v.project({ name: "atelier", accountId: "team_a" });
    v.project({ name: "atelier", accountId: "team_b" });
    const solo = v.project({ name: "solo", accountId: "team_a" });
    for (let i = 0; i < 4; i += 1) v.project({ name: `lot-${i}`, accountId: "team_b" });
    const mod = direct(v);
    check("a name that answers in one space finds its site, with that space", (await mod.findApp({ name: "solo" })).id === solo.id && (await mod.findApp({ name: "solo" })).scope === "team_a");
    const twins = await rejects(mod.findApp({ name: "atelier" }));
    check("a name that answers in two spaces is never settled by picking one (rule 5)", twins?.code === EXIT.ERROR && twins.candidates?.length === 2, twins?.message);
    const none = await rejects(mod.findApp({ name: "nulle-part" }));
    check("absent everywhere, every space having answered: code 4", none?.code === EXIT.NOT_FOUND, none?.message);
    v.fail("GET", /^\/v9\/projects\/nulle-part$/, 500);
    const unsure = await rejects(direct(v).findApp({ name: "nulle-part" }));
    check("one space that fails: the absence is not established, never code 4 (rule 4)", unsure?.code === EXIT.ERROR && /not established/.test(unsure.message), unsure?.message);
    const all = await direct(v).listApps();
    check("every page of every space is listed", all.length === 7, String(all.length));
    v.fail("GET", /^\/v9\/projects$/, 500);
    const broken = await rejects(direct(v).listApps());
    check("a page that fails fails the list, never a shorter list", broken?.code === EXIT.ERROR);
  }

  // ── 3. Creating a site: a chosen space, a lookup that succeeded, the EU region (rules 4, 5, 10)
  {
    const v = fakeVercel({ teams: TEAMS });
    const undecided = await rejects(direct(v).createApp({ name: "neuf", region: "fra1" }));
    check("two spaces and none chosen: refused, with the candidates and the procedure", undecided?.code === EXIT.ERROR && undecided.candidates?.length === 2 && /#space/.test(undecided.procedure) && v.projects.length === 0);
    const dir = project();
    const made = await cli(v, ["create", "--name", "neuf"], { dir, options: { scope: "team_a" } });
    const stored = v.projects.find((p) => p.name === "neuf");
    check("created in the chosen space, in the EU region by default (Frankfurt), as a Next.js site", made.code === 0 && made.out.created === true && stored?.accountId === "team_a" && stored.serverlessFunctionRegion === "fra1" && stored.framework === "nextjs", JSON.stringify(made.out));
    const recorded = JSON.parse(readFileSync(join(dir, ".hypervibe", "resources.json"), "utf8")).resources.find((r) => r.kind === "host-app");
    check("... and recorded in the project's manifest with its identifier, space and region (rule 10)", recorded?.id === stored.id && recorded.region === "fra1" && recorded.scope === "team_a" && recorded.provider === "vercel", JSON.stringify(recorded));
    const again = await cli(v, ["create", "--name", "neuf"], { dir, options: { scope: "team_a" } });
    check("asked again: found, never created twice", again.code === 0 && again.out.created === false && v.projects.filter((p) => p.name === "neuf").length === 1);
    v.fail("GET", /^\/v9\/projects\/autre$/, 500);
    const before = v.calls.length;
    const unsure = await cli(v, ["create", "--name", "autre"], { dir: project(), options: { scope: "team_a" } });
    check("a lookup that fails creates nothing (rule 4)", unsure.code === EXIT.ERROR && !v.calls.slice(before).some((c) => c.method === "POST"));
    const us = await cli(v, ["create", "--name", "ailleurs", "--region", "gru9"], { dir: project(), options: { scope: "team_a" } });
    check("a region the host does not have is refused before anything is created (code 6)", us.code === EXIT.UNSUPPORTED && !v.projects.some((p) => p.name === "ailleurs"));
  }

  // ── 4. Variables: never in an argument, secrets kept secret, nothing deleted (rules 2, 6) ─
  {
    const v = fakeVercel({ teams: TEAMS });
    const p = v.project({ name: "vars", accountId: "team_a" });
    const dir = project(manifest([{ kind: "host-app", name: "vars", id: p.id, provider: "vercel", scope: "team_a" }]));
    const set = await cli(v, ["vars", "set", "--environments", "production,preview,development"], { dir, stdin: "NEXT_PUBLIC_URL=https://exemple.fr\nSECRET_KEY=s3cret-valeur\n" });
    const env = v.env(p.id);
    const pub = env.filter((e) => e.key === "NEXT_PUBLIC_URL");
    const sec = env.filter((e) => e.key === "SECRET_KEY");
    check("a public variable is one readable entry for every environment", set.code === 0 && pub.length === 1 && pub[0].type === "encrypted" && pub[0].target.length === 3, JSON.stringify(set.out));
    check("a secret is sensitive in production and preview (rule 2)", sec.some((e) => e.type === "sensitive" && e.target.join() === "production,preview"));
    check("... readable only in development, where the host refuses a secret, and the answer says so", sec.some((e) => e.type === "encrypted" && e.target.join() === "development") && set.out.readable?.development?.includes("SECRET_KEY"));
    check("the answer carries names, never a value", !JSON.stringify(set.out).includes("s3cret-valeur") && set.out.written?.production?.includes("SECRET_KEY"));
    // A valid line on the standard input too: the refusal must come from the argument alone.
    const inArgs = await cli(v, ["vars", "set", "OTHER=valeur-en-argument"], { dir, stdin: "VALID=1\n" });
    check("a value given as an argument is refused, nothing written at all (rule 2)", inArgs.code === EXIT.ERROR && /never as arguments/.test(inArgs.out.error ?? "") && !v.env(p.id).some((e) => e.key === "OTHER" || e.key === "VALID") && !JSON.stringify(inArgs.out).includes("valeur-en-argument"));
    const badLine = await cli(v, ["vars", "set"], { dir, stdin: "PAS UNE LIGNE secret-a-ne-pas-repeter\n" });
    check("a line that is not NAME=VALUE is refused without being repeated", badLine.code === EXIT.ERROR && !JSON.stringify(badLine.out).includes("secret-a-ne-pas-repeter"));

    env.push({ id: "env_exact", key: "API_KEY", value: "ancienne", type: "sensitive", target: ["production", "preview"], gitBranch: null });
    await cli(v, ["vars", "set"], { dir, stdin: "API_KEY=nouvelle\n" });
    const exact = v.env(p.id).filter((e) => e.key === "API_KEY");
    check("an entry that covers exactly these environments is updated in place, never deleted", exact.length === 1 && exact[0].id === "env_exact" && exact[0].value === "nouvelle");

    env.push({ id: "env_large", key: "DB", value: "ancienne", type: "encrypted", target: ["production", "preview", "development"], gitBranch: null });
    await cli(v, ["vars", "set", "--environments", "production"], { dir, stdin: "DB=nouvelle\n" });
    const db = v.env(p.id).filter((e) => e.key === "DB");
    const kept = db.find((e) => e.id === "env_large");
    const fresh = db.find((e) => e.id !== "env_large");
    check("an entry that spills over is narrowed to its other environments, with its value (rule 6)", kept?.target.join() === "preview,development" && kept.value === "ancienne");
    check("... and the new value is written where it was asked, as a secret", fresh?.target.join() === "production" && fresh.value === "nouvelle" && fresh.type === "sensitive");

    env.push({ id: "env_z", key: "Z", value: "ancienne", type: "encrypted", target: ["production", "preview"], gitBranch: null });
    v.fail("POST", new RegExp(`^/v10/projects/${p.id}/env$`), 500);
    const failed = await cli(v, ["vars", "set", "--environments", "production"], { dir, stdin: "Z=nouvelle\n" });
    const z = v.env(p.id).filter((e) => e.key === "Z");
    check("a creation that fails puts the narrowed entry back: the variable never disappears", failed.code === EXIT.ERROR && z.length === 1 && z[0].target.join() === "production,preview" && z[0].value === "ancienne", JSON.stringify(z));

    const list = await cli(v, ["vars", "list"], { dir });
    check("the list gives names, environments and secrecy, never a value", list.code === 0 && list.out.vars.some((x) => x.name === "SECRET_KEY" && x.secret) && !JSON.stringify(list.out).includes("nouvelle"));

    env.push({ id: "env_r", key: "R", value: "x", type: "encrypted", target: ["production", "preview"], gitBranch: null });
    await cli(v, ["vars", "remove", "R", "--environments", "production"], { dir });
    const narrowedR = v.env(p.id).find((e) => e.key === "R");
    await cli(v, ["vars", "remove", "R", "--environments", "preview"], { dir });
    check("removing a variable from some environments narrows it, from all of them removes it", narrowedR?.target.join() === "preview" && !v.env(p.id).some((e) => e.key === "R"));

    // The read goes through the host's command line (its API does not decrypt the older
    // variables): a fake one here, which writes what the real one writes, secrets as KEY="".
    const runs = [];
    const fakeRun = (cmd, args, opts) => {
      const link = JSON.parse(readFileSync(join(opts.cwd, ".vercel", "project.json"), "utf8"));
      runs.push({ cmd, args, opts, link });
      writeFileSync(args[2], 'SECRET_KEY=""\nNEXT_PUBLIC_URL="https://exemple.fr"\nPLAIN="on"\n');
      return { status: 0, stdout: "", stderr: "" };
    };
    const read = await direct(v, { runCli: fakeRun }).readVars({ id: p.id, name: "vars", scope: "team_a" }, "production");
    check("a backup reads the values the host's tool gives back", read.values.NEXT_PUBLIC_URL === "https://exemple.fr" && read.values.PLAIN === "on");
    check("... lists the secrets it never gives, never as an empty value (rule 2)", read.unreadable.includes("SECRET_KEY") && !("SECRET_KEY" in read.values));
    check("... hands the token to the tool in its environment, never in an argument", runs[0]?.opts.env?.VERCEL_TOKEN === TOKEN && !runs[0].args.some((a) => String(a).includes(TOKEN)));
    check("... in a temporary folder linked to THIS site, removed afterwards", runs[0]?.link.projectId === p.id && runs[0].link.orgId === "team_a" && !existsSync(runs[0].opts.cwd));
    const broken = await rejects(direct(v, { runCli: () => ({ status: 1, stdout: "", stderr: "Error: not authorized" }) }).readVars({ id: p.id, name: "vars", scope: "team_a" }, "production"));
    check("a tool that fails is an error with its procedure, never an empty backup", broken?.code === EXIT.ERROR && /#sign-in/.test(broken.procedure ?? ""));
  }

  // ── 5. Waiting for THIS deployment (rule 7) ────────────────────────────────
  {
    const v = fakeVercel({ teams: TEAMS });
    const p = v.project({ name: "attente", accountId: "team_a" });
    const dir = project(manifest([{ kind: "host-app", name: "attente", id: p.id, provider: "vercel", scope: "team_a" }]));
    const sha = "a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0";
    v.deployment({ projectId: p.id, sha: "0000000000000000000000000000000000000000", target: "production", states: ["READY"] });
    v.deployment({ projectId: p.id, sha, target: "production", states: ["QUEUED", "BUILDING", "READY"] });
    const ready = await cli(v, ["wait", "--sha", sha, "--timeout", "30"], { dir });
    check("the deployment of this commit, followed to the end: ready, with its address", ready.code === 0 && ready.out.state === "ready" && ready.out.sha === sha && /^https:\/\//.test(ready.out.url ?? ""), JSON.stringify(ready.out));
    const short = await cli(v, ["wait", "--sha", sha.slice(0, 7), "--timeout", "30"], { dir });
    check("a shortened commit finds it too (compared by prefix)", short.code === 0 && short.out.sha === sha);
    const failing = "f".repeat(40);
    v.deployment({ projectId: p.id, sha: failing, target: "production", states: ["BUILDING", "ERROR"] });
    const ko = await cli(v, ["wait", "--sha", failing, "--timeout", "30"], { dir });
    check("a failed build is said as such, and is not a success", ko.code === EXIT.ERROR && ko.out.state === "failed");
    const team = "e".repeat(40);
    v.deployment({ projectId: p.id, sha: team, target: "production", states: ["READY"], commitShaKey: "commitSha" });
    const fromCi = await cli(v, ["wait", "--sha", team, "--timeout", "30"], { dir });
    check("a deployment the forge's CI made (its commit in meta.commitSha) is recognised", fromCi.code === 0 && fromCi.out.state === "ready");
    const never = await cli(v, ["wait", "--sha", "d".repeat(40), "--timeout", "1"], { dir });
    check("no deployment of this commit: a timeout that says so, never the latest one", never.code === EXIT.ERROR && never.out.state === "timeout" && /no deployment/.test(never.out.reason ?? ""));
    const noTarget = await cli(v, ["wait"], { dir });
    check("waiting without a commit or an identifier is refused (never \"the latest run\")", noTarget.code === EXIT.ERROR && /rule 7/.test(noTarget.out.error));
    v.fail("GET", /^\/v7\/deployments$/, 500, { times: 6 });
    const probeKo = await cli(v, ["wait", "--sha", sha, "--timeout", "30"], { dir });
    check("three reads that fail in a row are an error, not a wait forever", probeKo.code === EXIT.ERROR && /following the deployment/.test(probeKo.out.error ?? ""), JSON.stringify(probeKo.out));
  }

  // ── 6. Addresses are read, and a site knows its own (rule 5) ───────────────
  {
    const v = fakeVercel({ teams: TEAMS });
    const p = v.project({ name: "site", accountId: "team_a", aliases: ["site-equipe-a.vercel.app", "www.site.fr"] });
    const other = v.project({ name: "site-pro", accountId: "team_a", aliases: ["site-pro-equipe-a.vercel.app"] });
    const bare = v.project({ name: "jamais", accountId: "team_a" });
    const dir = project(manifest([{ kind: "host-app", name: "site", id: p.id, provider: "vercel", scope: "team_a" }]));
    const addr = await cli(v, ["address"], { dir });
    check("the production address is read, the person's own domain first", addr.code === 0 && addr.out.url === "https://www.site.fr" && addr.out.aliases.length === 2, JSON.stringify(addr.out));
    // A domain that only sends to another one is never the site's address, wherever it stands in the list.
    {
      const w = fakeVercel({ teams: TEAMS });
      const q = w.project({ name: "vitrine", accountId: "team_a", aliases: ["vitrine-equipe-a.vercel.app", "vitrine.fr", "www.vitrine.fr"] });
      const d = project(manifest([{ kind: "host-app", name: "vitrine", id: q.id, provider: "vercel", scope: "team_a" }]));
      const attached = await cli(w, ["domain", "attach", "vitrine.fr", "--redirect-to", "www.vitrine.fr"], { dir: d });
      const seul = await cli(w, ["address"], { dir: d });
      check("a domain that is only a redirect is not the site's address: the one it leads to is", attached.code === 0 && seul.code === 0 && seul.out.url === "https://www.vitrine.fr" && seul.out.aliases.length === 3, JSON.stringify([attached.out, seul.out]));
      w.fail("GET", /^\/v9\/projects\/[^/]+\/domains$/, 500, { times: 6 });
      const ko = await cli(w, ["address"], { dir: d });
      check("... and domains that cannot be read are an error, never a guess", ko.code !== 0 && !ko.out.url, JSON.stringify(ko.out));
    }
    const none = await cli(v, ["address", "--name", "jamais"], { dir: project() });
    check("a site never deployed has no address yet (code 4), never a composed one", none.code === EXIT.NOT_FOUND && bare.id);
    const mine = v.deployment({ projectId: p.id, sha: "1".repeat(40), target: null });
    const theirs = v.deployment({ projectId: other.id, sha: "2".repeat(40), target: null });
    v.alias("site-git-feature-equipe-a.vercel.app", p.id);
    const owns = async (url) => (await cli(v, ["owns", url], { dir })).out;
    check("its production domain is its own", (await owns("https://www.site.fr/api/webhooks/stripe")).owned === true);
    check("a deployment's own address is its own", (await owns(`https://${mine.url}/api/x`)).kind === "deployment");
    check("a branch's alias is its own", (await owns("https://site-git-feature-equipe-a.vercel.app")).kind === "preview");
    check("another site's address at the same host is never its own, even with a name that starts like it", (await owns(`https://${theirs.url}`)).owned === false && (await owns("https://site-pro-equipe-a.vercel.app")).owned === false);
    check("an unrelated domain is not its own", (await owns("https://autre.example.com")).owned === false);
    check("the host's shared domain is told apart from the person's own domain", (await owns("https://site-equipe-a.vercel.app")).onHostDomain === true && (await owns("https://www.site.fr")).onHostDomain === false);

    // A new domain repoints the site's own addresses on the host's domain, and those only.
    const text = [
      `wh_1 https://site-equipe-a.vercel.app/api/webhooks/stripe`,
      `wh_2 https://${theirs.url}/api/webhooks/stripe`,
      `wh_3 https://www.site.fr/api/webhooks/stripe`,
      `wh_4 https://site-git-feature-equipe-a.vercel.app/api/x`,
      `APP_URL = "https://site-equipe-a.vercel.app.exemple.com"`,
      `wh_5 https://api.stripe.com/v1`,
    ].join("\n");
    const moved = await cli(v, ["retarget", "--to-origin", "https://nouveau.fr"], { dir, stdin: text });
    const lines = (moved.out.text ?? "").split("\n");
    check("the site's default address and its previews are repointed, paths kept", moved.code === 0 && lines[0] === "wh_1 https://nouveau.fr/api/webhooks/stripe" && lines[3] === "wh_4 https://nouveau.fr/api/x", JSON.stringify(moved.out));
    check("... another site's address at the same host is listed, never touched", lines[1] === text.split("\n")[1] && moved.out.others.includes(`https://${theirs.url}`));
    check("... the person's own domain, a longer host that merely starts alike, and a third party stay as they are", lines[2] === text.split("\n")[2] && lines[4] === text.split("\n")[4] && lines[5] === text.split("\n")[5]);
    check("... and the changed lines are given, for a caller that patches them one by one", moved.out.changes?.length === 2 && moved.out.changes[0].line === 1);
    const bad = await cli(v, ["retarget", "--to-origin", "https://nouveau.fr/chemin"], { dir, stdin: text });
    check("a domain given with a path is refused: nothing changed", bad.code === EXIT.ERROR && !bad.out.text);
  }

  // ── 7. Previews ────────────────────────────────────────────────────────────
  {
    const v = fakeVercel({ teams: TEAMS, pageSize: 2 });
    const p = v.project({ name: "apercus", accountId: "team_a" });
    const other = v.project({ name: "voisin", accountId: "team_a" });
    const prod = v.deployment({ projectId: p.id, sha: "3".repeat(40), target: "production" });
    const states = [["READY"], ["QUEUED", "BUILDING"], ["ERROR"]];
    const previews = [0, 1, 2].map((i) => v.deployment({ projectId: p.id, sha: `${i}`.repeat(40), ref: `branche-${i}`, target: null, states: states[i] }));
    const foreign = v.deployment({ projectId: other.id, sha: "9".repeat(40), target: null });
    const dir = project(manifest([{ kind: "host-app", name: "apercus", id: p.id, provider: "vercel", scope: "team_a" }]));
    const list = await cli(v, ["previews"], { dir });
    check("every preview is listed, every page, never the production one", list.code === 0 && list.out.previews.length === 3 && !list.out.previews.some((x) => x.id === prod.uid), String(list.out.previews?.length));
    const stateOf = (d) => list.out.previews?.find((x) => x.id === d.uid)?.state;
    check("each preview says its state in the contract's words", stateOf(previews[0]) === "ready" && stateOf(previews[1]) === "building" && stateOf(previews[2]) === "failed", JSON.stringify(list.out.previews?.map((x) => x.state)));
    const refusedProd = await cli(v, ["delete-preview", prod.uid], { dir });
    const refusedForeign = await cli(v, ["delete-preview", foreign.uid], { dir });
    check("a production deployment, or another site's, is never deleted as a preview", refusedProd.code === EXIT.ERROR && refusedForeign.code === EXIT.ERROR && v.deployments.includes(prod) && v.deployments.includes(foreign));
    const gone = await cli(v, ["delete-preview", previews[0].uid], { dir });
    check("a preview is deleted", gone.code === 0 && gone.out.deleted === true && !v.deployments.includes(previews[0]));
    const again = await cli(v, ["delete-preview", previews[0].uid], { dir });
    check("... and asked again, it says it is absent, not a failure", again.code === 0 && again.out.absent === true);
    v.fail("GET", /^\/v7\/deployments$/, 500);
    const broken = await cli(v, ["previews"], { dir });
    check("a list that fails is an error, never \"no preview\" (rule 4)", broken.code === EXIT.ERROR);
  }

  // The host's own firewall and AI robots (aiCrawlers, 3.4.38): read only.
  {
    const v = fakeVercel({ teams: TEAMS });
    const p = v.project({ name: "robots", accountId: "team_a" });
    const dir = project(manifest([{ kind: "host-app", name: "robots", id: p.id, provider: "vercel", scope: "team_a" }]));
    const config = (aiBots, more = {}) => ({ active: { firewallEnabled: true, managedRules: aiBots === undefined ? {} : { ai_bots: aiBots }, ...more }, draft: null, versions: [] });
    const never = await cli(v, ["ai-crawlers"], { dir });
    check("a firewall never configured: its rule on AI robots is at its default, nothing is turned away", never.code === 0 && never.out.configured === false && never.out.turnsAway === false && /never configured/.test(never.out.findings?.[0] ?? ""), JSON.stringify(never.out));
    check("... read at the site by its identifier, in its space, with the sheet's section to read it by hand", v.calls.at(-1).path === "/v1/security/firewall/config" && v.calls.at(-1).query.projectId === p.id && v.calls.at(-1).query.teamId === "team_a" && /#ai-robots$/.test(never.out.procedure ?? ""), JSON.stringify(v.calls.at(-1)));
    p.firewall = config({ active: false, action: "deny" });
    const off = await cli(v, ["ai-crawlers"], { dir });
    p.firewall = config({ active: true, action: "log" });
    const log = await cli(v, ["ai-crawlers"], { dir });
    check("a rule that is inactive, or that only records, turns nothing away", off.out.turnsAway === false && /inactive/.test(off.out.findings[0]) && log.out.turnsAway === false && /only records/.test(log.out.findings[0]));
    p.firewall = config({ active: true, action: "deny" });
    const deny = await cli(v, ["ai-crawlers"], { dir });
    check("Deny turns AI robots away, and it is said", deny.code === 0 && deny.out.turnsAway === true && /ai_bots: deny/.test(deny.out.findings[0]), JSON.stringify(deny.out.findings));
    p.firewall = config({ active: true, action: "log", ruleGroups: { "ai-crawlers": { active: true, action: "deny" }, "ai-assistants": { active: false, action: "deny" } } });
    const group = await cli(v, ["ai-crawlers"], { dir });
    check("a category that denies is found whatever its depth, and named", group.out.turnsAway === true && /ai-crawlers: deny/.test(group.out.findings[0]) && !/ai-assistants/.test(group.out.findings[0]));
    p.firewall = config({ active: true, action: "deny" }, { firewallEnabled: false });
    const disabled = await cli(v, ["ai-crawlers"], { dir });
    p.firewall = { ...config({ active: false }), draft: { firewallEnabled: true } };
    const draft = await cli(v, ["ai-crawlers"], { dir });
    check("a firewall disabled turns nothing away; changes not published are said and count for nothing", disabled.out.turnsAway === false && disabled.out.firewallEnabled === false && draft.out.draft === true && draft.out.turnsAway === false && draft.out.findings.some((f) => /not published/.test(f)));
    check("nothing was ever written: every call was a reading", v.calls.every((c) => c.method === "GET"));
    p.firewall = { error: "unexpected" };
    const odd = await cli(v, ["ai-crawlers"], { dir });
    v.fail("GET", /^\/v1\/security\/firewall\/config$/, 500, { times: 9 });
    const broken = await cli(v, ["ai-crawlers"], { dir });
    check("an answer without the documented shape, or a reading that fails, is an error, never \"nothing turned away\" (rule 4)", odd.code === EXIT.ERROR && broken.code !== 0 && broken.out.turnsAway === undefined, `${odd.code}/${broken.code}`);
    const scw = await import(pathToFileURL(join(SCRIPTS, "host", "providers", "scaleway", "index.mjs")).href);
    check("a host with no such rule says so (not supported), with its sheet", typeof scw.aiCrawlers !== "function" && /#ai-robots$/.test(scw.meta.unsupported?.aiCrawlers ?? ""));
    // The project's envelope at the host, removed once empty (removeEmptyScope, 08/12/2026): the host
    // that keeps a site in one carries the verb, the one whose sites live in none says so.
    check("the host that keeps a site in an envelope of the project removes it once empty; the one that has none says so, with its sheet", typeof scw.removeEmptyScope === "function" && !("removeEmptyScope" in (scw.meta.unsupported ?? {})) && typeof vercel.removeEmptyScope !== "function" && /#empty-scope$/.test(vercel.meta.unsupported?.removeEmptyScope ?? ""));
  }

  // ── 8. Domains: the records come from the host ─────────────────────────────
  {
    const v = fakeVercel({ teams: TEAMS });
    const p = v.project({ name: "domaine", accountId: "team_a" });
    const other = v.project({ name: "autre", accountId: "team_a" });
    const dir = project(manifest([{ kind: "host-app", name: "domaine", id: p.id, provider: "vercel", scope: "team_a" }]));
    const attached = await cli(v, ["domain", "attach", "exemple.fr"], { dir });
    const types = (attached.out.records ?? []).map((r) => `${r.type}:${r.for}`);
    check("attaching a domain gives the records the host asks for, each saying what it is for", attached.code === 0 && types.includes("A:apex") && types.includes("CNAME:subdomain") && types.includes("TXT:verification"), JSON.stringify(attached.out));
    check("... not verified yet, certificate pending", attached.out.verified === false && attached.out.certificate === "pending");
    v.configure("exemple.fr");
    const ok = await cli(v, ["domain", "status", "exemple.fr"], { dir });
    check("once the records are in place: verified, certificate ready", ok.code === 0 && ok.out.verified === true && ok.out.certificate === "ready" && !(ok.out.records ?? []).some((r) => r.for === "verification"));
    // A read of the records that fails is said, never an empty list (rule 4): /add-domain waited for
    // records that never came, with nothing to tell (final review, 3.6).
    v.fail("GET", /^\/v6\/domains\/exemple\.fr\/config$/, 500);
    const unread = await cli(v, ["domain", "status", "exemple.fr"], { dir });
    check("a read of the records that fails is said, never an empty list of records (rule 4)", unread.code === EXIT.ERROR && /reading the records Vercel asks for exemple\.fr/.test(unread.out.error ?? "") && !("records" in unread.out), JSON.stringify(unread.out));
    v.fail("GET", /^\/v6\/domains\/refus\.exemple\.fr\/config$/, 403);
    const refusedRead = await cli(v, ["domain", "attach", "refus.exemple.fr"], { dir });
    check("... and a refusal of that read, on attach as on status: said, no record given", refusedRead.code !== 0 && /reading the records Vercel asks for refus\.exemple\.fr/.test(refusedRead.out.error ?? "") && !("records" in refusedRead.out), JSON.stringify(refusedRead.out));
    // www attached with a permanent redirect to the domain (lot 8, step 5b).
    const www = await cli(v, ["domain", "attach", "www.exemple.fr", "--redirect-to", "exemple.fr"], { dir });
    check("www attached with a permanent redirect to the domain, read back at the host, its records given", www.code === 0 && www.out.redirect?.to === "exemple.fr" && www.out.redirect.status === 308 && v.domain("www.exemple.fr")?.redirect === "exemple.fr" && (www.out.records ?? []).some((r) => r.for === "subdomain"), JSON.stringify(www.out));
    await cli(v, ["domain", "attach", "blog.exemple.fr"], { dir });
    const later = await cli(v, ["domain", "attach", "blog.exemple.fr", "--redirect-to", "exemple.fr"], { dir });
    check("... an address already on the site gets its redirect set in place", later.code === 0 && later.out.redirect?.to === "exemple.fr" && v.domain("blog.exemple.fr")?.redirectStatusCode === 308, JSON.stringify(later.out));
    v.ignoreRedirects();
    const ignored = await cli(v, ["domain", "attach", "shop.exemple.fr", "--redirect-to", "exemple.fr"], { dir });
    v.ignoreRedirects(false);
    check("... a redirect the host accepts and does not keep: never said redirected (read back)", ignored.code === EXIT.ERROR && /not said redirected/.test(ignored.out.error ?? ""), JSON.stringify(ignored.out));
    const itself = await cli(v, ["domain", "attach", "exemple.fr", "--redirect-to", "Exemple.fr."], { dir });
    const outside = await cli(v, ["domain", "status", "www.exemple.fr", "--redirect-to", "exemple.fr"], { dir });
    const notDomain = await cli(v, ["domain", "attach", "www2.exemple.fr", "--redirect-to", "https://exemple.fr/"], { dir });
    check("... a redirect to itself, outside attach, or to something that is not a domain: refused before anything is asked", itself.code === EXIT.ERROR && /itself/.test(itself.out.error ?? "") && outside.code === EXIT.ERROR && /goes with domain attach/.test(outside.out.error ?? "") && notDomain.code === EXIT.ERROR && !v.domain("www2.exemple.fr"), JSON.stringify([itself.out, outside.out, notDomain.out]));
    const taken = await cli(v, ["domain", "attach", "exemple.fr", "--name", "autre"], { dir: project() });
    check("a domain another site holds is refused, nothing changed", taken.code === EXIT.ERROR && other.id);
    // An address taken off a site, so that another one carries it (lot 7, 4d: /transfer-project).
    const shown = async (site, name) => (await v.fetch(`https://api.vercel.com/v9/projects/${site}/domains/${name}?teamId=team_a`, { headers: { Authorization: `Bearer ${TOKEN}` } })).status === 200;
    const elsewhere = await cli(v, ["domain", "detach", "exemple.fr", "--name", "autre"], { dir: project() });
    check("an address another site carries is never taken from it: not this site's, said so, nothing removed", elsewhere.code === 0 && elsewhere.out.detached === false && elsewhere.out.wasAttached === false && (await shown(p.id, "exemple.fr")), JSON.stringify(elsewhere.out));
    const sharedDir = project(manifest([{ kind: "host-app", name: "domaine", id: p.id, shared: true, provider: "vercel", scope: "team_a" }]));
    const sharedTry = await cli(v, ["domain", "detach", "exemple.fr"], { dir: sharedDir });
    check("... nor from a site the manifest declares shared", sharedTry.code === EXIT.ERROR && (await shown(p.id, "exemple.fr")));
    const odd = await cli(v, ["domain", "constructor", "exemple.fr"], { dir });
    check("... and an unknown gesture on a domain is a usage error, never a verb looked up", odd.code === EXIT.ERROR && /attach\|status\|detach/.test(odd.out.error ?? ""), JSON.stringify(odd.out));
    const detached = await cli(v, ["domain", "detach", "exemple.fr"], { dir });
    const after = await cli(v, ["domain", "status", "exemple.fr"], { dir });
    check("an address is taken off its site, read back at the host: the host no longer shows it", detached.code === 0 && detached.out.detached === true && detached.out.wasAttached === true && !(await shown(p.id, "exemple.fr")) && after.code === EXIT.NOT_FOUND, JSON.stringify(detached.out));
    const again = await cli(v, ["domain", "detach", "exemple.fr"], { dir });
    check("... asked again: the site does not carry it, said so, not a failure", again.code === 0 && again.out.detached === false && again.out.wasAttached === false);
    await cli(v, ["domain", "attach", "garde.fr"], { dir });
    v.keepDomainsOnDelete();
    const lost = await cli(v, ["domain", "detach", "garde.fr"], { dir });
    v.keepDomainsOnDelete(false);
    check("a removal the host answers and does not apply is never said done (read back)", lost.code === EXIT.ERROR && /not said detached/.test(lost.out.error ?? "") && (await shown(p.id, "garde.fr")), JSON.stringify(lost.out));
    v.fail("DELETE", /\/domains\/garde\.fr$/, 500);
    const refusedRemoval = await cli(v, ["domain", "detach", "garde.fr"], { dir });
    check("... and a removal the host refuses is said refused, in its words, the address still there", refusedRemoval.code === EXIT.ERROR && /did not answer as expected \(taking garde\.fr off the site\)/.test(refusedRemoval.out.error ?? "") && (await shown(p.id, "garde.fr")), JSON.stringify(refusedRemoval.out));
  }

  // ── 8 bis. A site's link to a repository taken off (rule 1; lot 7, 4d) ────
  {
    const v = fakeVercel({ teams: TEAMS });
    const p = v.project({ name: "lie", accountId: "team_a", link: { type: "github", repoId: 9, org: "personne", repo: "lie" } });
    const off = await cli(v, ["disconnect"], { dir: project(manifest([{ kind: "host-app", name: "lie", id: p.id, provider: "vercel", scope: "team_a" }])) });
    check("`disconnect` takes the site's link to a repository off, read back at the host", off.code === 0 && off.out.disconnected === true && off.out.wasLinked === true && p.link === null, JSON.stringify(off.out));
    const shared = v.project({ name: "partage", accountId: "team_a", link: { type: "github", repoId: 10, org: "personne", repo: "partage" } });
    const kept = await cli(v, ["disconnect"], { dir: project(manifest([{ kind: "host-app", name: "partage", id: shared.id, shared: true, provider: "vercel", scope: "team_a" }])) });
    check("... never on a site the manifest declares shared", kept.code === EXIT.ERROR && shared.link?.repoId === 10, JSON.stringify(kept.out));
  }

  // ── 9. Suspend, destroy ────────────────────────────────────────────────────
  {
    const v = fakeVercel({ teams: TEAMS });
    const p = v.project({ name: "fin", accountId: "team_a" });
    const dir = project(manifest([{ kind: "host-app", name: "fin", id: p.id, provider: "vercel", scope: "team_a" }]));
    const paused = await cli(v, ["suspend", "--confirm", "fin"], { dir });
    check("a suspension is read back, not assumed", paused.code === 0 && paused.out.suspended === true && paused.out.verified === true);
    const wrong = await cli(v, ["destroy", "--confirm", "fi"], { dir });
    check("destroying demands the site's exact name: nothing done otherwise", wrong.code === EXIT.ERROR && v.projects.includes(p));
    const done = await cli(v, ["destroy", "--confirm", "fin"], { dir });
    check("destroyed, and checked gone", done.code === 0 && done.out.destroyed === true && done.out.verified === true && !v.projects.includes(p));
    const shared = v.project({ name: "commun", accountId: "team_a" });
    const dirShared = project(manifest([{ kind: "host-app", name: "commun", id: shared.id, shared: true, provider: "vercel", scope: "team_a" }]));
    const refused = await cli(v, ["destroy", "--confirm", "commun"], { dir: dirShared });
    check("a site the manifest declares shared is never destroyed from here", refused.code === EXIT.ERROR && v.projects.includes(shared));
  }

  // ── 10. What the plan allows, dated, and "unknown" when unread (rules 4, 8) ─
  {
    const v = fakeVercel({ teams: TEAMS });
    const hobby = await direct(v, { scope: "team_a" }).limits();
    check("a Hobby space: no commercial use, no data processing agreement, 300 s per request", hobby.plan === "hobby" && hobby.commercialUse === false && hobby.dpa === false && hobby.maxRequestSeconds === 300 && hobby.checked && hobby.sources.length > 0);
    const pro = await direct(v, { scope: "team_b" }).limits();
    check("a Pro space: commercial use, an agreement, 800 s", pro.plan === "pro" && pro.commercialUse === true && pro.dpa === true && pro.maxRequestSeconds === 800);
    v.fail("GET", /^\/v2\/teams\/team_a$/, 500, { times: 2 });
    const unread = await direct(v, { scope: "team_a" }).limits();
    check("a plan that cannot be read is \"unknown\", never the free one", unread.plan === "unknown" && unread.commercialUse === null && unread.dpa === null && Boolean(unread.reason));
    // The site's own space answers: a site of the Pro team, while the account would pick the
    // Hobby one for a new site. A fresh fake: the scripted failure above is not all spent.
    const w = fakeVercel({ teams: TEAMS });
    const site = w.project({ name: "boutique", accountId: "team_b" });
    const dir = project(manifest([{ kind: "host-app", name: "boutique", id: site.id, provider: "vercel", scope: "team_b" }]));
    const forSite = await cli(w, ["limits"], { dir, options: { scope: "team_a" } });
    check("the plan of a project's site is its own space's, not the account's choice", forSite.code === 0 && forSite.out.for === "site" && forSite.out.plan === "pro" && forSite.out.app?.id === site.id, JSON.stringify(forSite.out));
    const bare = project();
    const forAccount = await cli(w, ["limits"], { dir: bare, options: { scope: "team_a" } });
    check("... and without a site, the space chosen for new sites", forAccount.code === 0 && forAccount.out.for === "account" && forAccount.out.plan === "hobby", JSON.stringify(forAccount.out));
    // An older account's personal space: its site reads the account's own plan.
    const older = fakeVercel({ northstar: false, teams: TEAMS, userPlan: "pro" });
    const mine = older.project({ name: "perso" });
    const personal = await cli(older, ["limits"], { dir: project(manifest([{ kind: "host-app", name: "perso", id: mine.id, provider: "vercel" }])) });
    check("... and a site of a personal space reads the account's plan", personal.code === 0 && personal.out.for === "site" && personal.out.plan === "pro", JSON.stringify(personal.out));

    // What /quotas shows: the month's deployments and the sites of the space, every page, and
    // the usage page (traffic and compute are not in the API): no figure of the plan is invented.
    const q = fakeVercel({ teams: TEAMS, pageSize: 2 });
    for (const n of ["un", "deux", "trois"]) {
      const s = q.project({ name: n, accountId: "team_b" });
      q.deployment({ projectId: s.id, sha: n.padEnd(40, "0"), target: "production" });
    }
    q.project({ name: "ailleurs", accountId: "team_a" });
    const used = await direct(q, { scope: "team_b" }).quotas();
    check("the month's deployments and the space's sites are counted on every page", used.measured?.deploymentsThisMonth === 3 && used.measured?.sites === 3, JSON.stringify(used.measured));
    check("... with the space's usage page, and the plan of that space", used.dashboard === "https://vercel.com/equipe-b/~/usage" && used.plan === "pro");
    check("... and the plan's name as the host writes it, for what /quotas shows (D3)", used.planName === "Pro", JSON.stringify({ plan: used.plan, planName: used.planName }));
    q.fail("GET", /^\/v9\/projects$/, 500, { times: 1 });
    const half = await direct(q, { scope: "team_b" }).quotas();
    check("sites that cannot be counted are \"unread\" (null), never zero", half.measured?.sites === null && half.measured?.deploymentsThisMonth === 3, JSON.stringify(half.measured));
  }

  // ── 11. Deploying: from the linked repository, or the procedure ────────────
  {
    const v = fakeVercel({ teams: TEAMS });
    const linked = v.project({ name: "relie", accountId: "team_a", link: { type: "github", repoId: 42, org: "org", repo: "relie" } });
    const loose = v.project({ name: "libre", accountId: "team_a" });
    const dirLinked = project(manifest([{ kind: "host-app", name: "relie", id: linked.id, provider: "vercel", scope: "team_a" }]));
    const started = await cli(v, ["deploy", "--ref", "main"], { dir: dirLinked });
    check("a site linked to its repository deploys a branch, from its repository", started.code === 0 && /^dpl_/.test(started.out.id ?? "") && v.calls.some((c) => c.method === "POST" && c.path === "/v13/deployments"), JSON.stringify(started.out));
    const followed = await cli(v, ["wait", "--id", started.out.id, "--timeout", "30"], { dir: dirLinked });
    check("... and that deployment is followed by its identifier", followed.code === 0 && followed.out.state === "ready");
    const board = await cli(v, ["dashboard"], { dir: dirLinked });
    check("the site's page in the host's dashboard: its space, then its name", board.code === 0 && board.out.url === "https://vercel.com/equipe-a/relie", JSON.stringify(board.out));
    {
      // Bêta 3.5.0 (16/11/2026) : un deploiement direct sert l'etat du depot
      // distant, jamais les commits locaux non pousses. Un vrai depot git, son « origin » nu a cote.
      const g = (cwd, ...a) => spawnSync("git", ["-c", "core.hooksPath=" + join(WORK, "aucun-crochet"), "-c", "commit.gpgsign=false", "-c", "user.email=r@e.fr", "-c", "user.name=Recette", ...a], { cwd, encoding: "utf8", windowsHide: true });
      const bare = join(WORK, `origine-${n}.git`);
      const repo = project(manifest([{ kind: "host-app", name: "relie", id: linked.id, provider: "vercel", scope: "team_a" }]));
      g(WORK, "init", "-q", "--bare", "-b", "main", bare);
      g(repo, "init", "-q", "-b", "main");
      g(repo, "add", ".");
      g(repo, "commit", "-q", "-m", "le premier echafaudage");
      g(repo, "remote", "add", "origin", bare);
      const pushed = g(repo, "push", "-q", "origin", "main");
      if (pushed.status === 0) {
        const remoteSha = g(repo, "rev-parse", "HEAD").stdout.trim();
        writeFileSync(join(repo, "page.txt"), "la vraie page\n");
        g(repo, "add", "page.txt");
        g(repo, "commit", "-q", "-m", "la vraie page");
        const posts = () => v.calls.filter((c) => c.method === "POST" && c.path === "/v13/deployments").length;
        const before = posts();
        const refused = await cli(v, ["deploy", "--ref", "main"], { dir: repo });
        check("des commits locaux non pousses : le deploiement direct est refuse, en les nommant, rien n'est deploye", refused.code === EXIT.ERROR && refused.out.reason === "unpushed" && refused.out.unpushed?.length === 1 && /la vraie page/.test(refused.out.unpushed[0]) && /explicit agreement/.test(refused.out.error ?? "") && /--remote-state/.test(refused.out.error ?? "") && posts() === before, JSON.stringify(refused.out));
        const knowingly = await cli(v, ["deploy", "--ref", "main", "--remote-state"], { dir: repo });
        check("... deploye sciemment tel quel (--remote-state) : le commit servi et celui de ce poste sont dits, et l'ecart aussi", knowingly.code === 0 && knowingly.out.source?.deployedSha === remoteSha && knowingly.out.source?.matchesLocal === false && /NOT online/.test(knowingly.out.warning ?? "") && posts() === before + 1, JSON.stringify(knowingly.out));
        g(repo, "push", "-q", "origin", "main");
        writeFileSync(join(repo, "page.txt"), "une retouche pas encore commitee\n");
        const inStep = await cli(v, ["deploy", "--ref", "main"], { dir: repo });
        const head = g(repo, "rev-parse", "HEAD").stdout.trim();
        check("... une fois pousse : deploye, le commit servi est celui de ce poste, et une retouche non commitee est signalee", inStep.code === 0 && inStep.out.source?.deployedSha === head && inStep.out.source?.matchesLocal === true && /not committed: they are not online/.test(inStep.out.warning ?? "") && !/NOT online/.test(inStep.out.warning ?? ""), JSON.stringify(inStep.out));
        const absent = await cli(v, ["deploy", "--ref", "branche-jamais-poussee"], { dir: repo });
        check("... une branche absente du depot distant : refusee, rien ne part", absent.code === EXIT.ERROR && absent.out.reason === "not-on-remote", JSON.stringify(absent.out));
      } else check("le depot git de recette se prepare (git push vers un depot nu local)", false, pushed.stderr);
    }
    const sha = await cli(v, ["deploy", "--ref", "a".repeat(40)], { dir: dirLinked });
    check("a commit instead of a branch is refused, with the reason", sha.code === EXIT.ERROR);
    const dirLoose = project(manifest([{ kind: "host-app", name: "libre", id: loose.id, provider: "vercel", scope: "team_a" }]));
    const proc = await cli(v, ["deploy", "--ref", "main"], { dir: dirLoose });
    check("a site with no repository: not supported, with the procedure (code 6)", proc.code === EXIT.UNSUPPORTED && /#deploy-without-repository/.test(proc.out.procedure ?? ""));
    const awake = await cli(v, ["always-on", "--on"], { dir: dirLinked });
    check("a site that never sleeps has nothing to keep awake: not supported, with the procedure that says so (code 6)", awake.code === EXIT.UNSUPPORTED && /#always-on/.test(awake.out.procedure ?? ""), JSON.stringify(awake.out));

    // A folder linked to the site, then deployed by the host's own tool (a fake one here, which
    // prints what the real one prints); the deployment is read at the host for its identifier.
    const folder = project();
    const configure = (runCli) => vercel.configure({ credential: () => TOKEN, options: { ...OPTS, runCli }, projectDir: folder, fetchImpl: v.fetch });
    configure(() => ({ status: 1, stdout: "", stderr: "" }));
    await vercel.linkFolder({ id: loose.id, name: "libre", scope: "team_a" }, folder);
    await vercel.linkFolder({ id: loose.id, name: "libre", scope: "team_a" }, folder);
    const linkFile = JSON.parse(readFileSync(join(folder, ".vercel", "project.json"), "utf8"));
    const ignore = readFileSync(join(folder, ".gitignore"), "utf8");
    check("a folder is linked to THE site, in its space, and its link file kept out of the repository once", linkFile.projectId === loose.id && linkFile.orgId === "team_a" && ignore.split("\n").filter((l) => l.trim() === ".vercel").length === 1, JSON.stringify(linkFile));
    const made = v.deployment({ projectId: loose.id, target: "production", states: ["BUILDING", "READY"], url: "libre-abc123def-equipe-a.vercel.app" });
    const runs = [];
    configure((cmd, args, opts) => {
      runs.push({ args, opts });
      return { status: 0, stdout: "https://libre-abc123def-equipe-a.vercel.app\n", stderr: "\x1b[2K\x1b[GProduction      https://libre-abc123def-equipe-a.vercel.app [42s]\nAliased         https://libre-equipe-a.vercel.app\n" };
    });
    const fromFolder = await vercel.deploy({ id: loose.id, name: "libre", scope: "team_a" }, { environment: "production", folder });
    check("a site without a repository deploys its folder, and the deployment's identifier is read at the host", fromFolder.id === made.uid, JSON.stringify(fromFolder));
    check("... by the host's tool, in production, the token in its environment and never in an argument", runs[0]?.args.join(" ") === "deploy --yes --prod" && runs[0].opts.env?.VERCEL_TOKEN === TOKEN && runs[0].opts.cwd === folder);
    // Run by an agent, the tool prints a JSON report on stdout and labels a preview "Preview".
    const seen = v.deployment({ projectId: loose.id, target: null, states: ["BUILDING", "READY"], url: "libre-prev12345-equipe-a.vercel.app" });
    configure((cmd, args, opts) => {
      runs.push({ args, opts });
      return { status: 0, stdout: JSON.stringify({ status: "ok", deployment: { url: "https://libre-prev12345-equipe-a.vercel.app", productionUrl: null } }, null, 2), stderr: "  Preview         https://libre-prev12345-equipe-a.vercel.app\n" };
    });
    const preview = await vercel.deploy({ id: loose.id, name: "libre", scope: "team_a" }, { environment: "preview", folder });
    check("a preview deployed from its folder by an agent is found, not reported as a failure", preview.id === seen.uid && runs.at(-1)?.args.join(" ") === "deploy --yes", JSON.stringify(preview));
    const before = runs.length;
    const other = project();
    const refusedFolder = await rejects(vercel.deploy({ id: loose.id, name: "libre", scope: "team_a" }, { environment: "production", folder: other }));
    check("a folder that is not linked to THIS site is never deployed", refusedFolder?.code === EXIT.ERROR && runs.length === before);

    // The repository: linked through the tool, then read at the host.
    configure((cmd, args) => {
      runs.push({ args });
      loose.link = { type: "github", repoId: 7, org: "studio", repo: "libre" };
      return { status: 0, stdout: "Connected", stderr: "" };
    });
    const connected = await vercel.connectRepository({ id: loose.id, name: "libre", scope: "team_a" }, { owner: "studio", name: "libre" });
    check("the repository is linked, and the link is read at the host", connected.connected === true && connected.repo === "studio/libre" && runs.at(-1)?.args.join(" ") === "git connect --yes");
    const bare = v.project({ name: "sans-lien", accountId: "team_a" });
    const bareFolder = project();
    configure(() => ({ status: 1, stdout: "", stderr: "Error: the application is not installed" }));
    await vercel.linkFolder({ id: bare.id, name: "sans-lien", scope: "team_a" }, bareFolder);
    vercel.configure({ credential: () => TOKEN, options: { ...OPTS, runCli: () => ({ status: 0, stdout: "", stderr: "" }) }, projectDir: bareFolder, fetchImpl: v.fetch });
    const notLinked = await rejects(vercel.connectRepository({ id: bare.id, name: "sans-lien", scope: "team_a" }, { owner: "studio", name: "sans-lien" }));
    check("a link the host does not show is not made, even when the tool says nothing: the procedure", notLinked?.code === EXIT.ERROR && /#connect-repository/.test(notLinked.procedure ?? ""));
    check("the files a project carries follow the region chosen at the site's creation", JSON.parse(vercel.runtime({ region: "cdg1" }).files[0].content).regions[0] === "cdg1");
  }

  // ── 11b. The sign-in the host's tool keeps: the freshest file wins ─────────
  // The tool's data folder moved between versions (v59 moved it again, on Windows too): a move
  // leaves the old files behind, frozen, and the first file found used to be a dead one (seen on
  // 2026-08-17 and 2026-09-17). Here the folders are temporary ones, never the machine's.
  {
    const { utimesSync } = await import("node:fs");
    const saved = { APPDATA: process.env.APPDATA, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, XDG_DATA_HOME: process.env.XDG_DATA_HOME };
    const data = mkdtempSync(join(tmpdir(), "hv host cli "));
    try {
      process.env.APPDATA = data;
      process.env.HOME = data;
      process.env.USERPROFILE = data;
      process.env.XDG_DATA_HOME = data;
      const recent = process.platform === "win32" ? join(data, "xdg.data", "com.vercel.cli") : process.platform === "darwin" ? join(data, ".local", "share", "com.vercel.cli") : join(data, "com.vercel.cli", "Data");
      const old = process.platform === "win32" ? join(data, "com.vercel.cli", "Data") : process.platform === "darwin" ? join(data, "Library", "Application Support", "com.vercel.cli", "Data") : join(data, "com.vercel.cli");
      const put = (dir, file, content, agoSeconds) => {
        mkdirSync(dir, { recursive: true });
        const p = join(dir, file);
        writeFileSync(p, JSON.stringify(content));
        const at = new Date(Date.now() - agoSeconds * 1000);
        utimesSync(p, at, at);
      };
      put(old, "auth.json", { token: "jeton-fige" }, 3600);
      put(recent, "auth.json", { token: "jeton-vivant" }, 10);
      check("the sign-in comes from the freshest file of the tool", vercel.localLogin() === "jeton-vivant");
      put(recent, "auth.json", {}, 5);
      check("... and a fresh file without a token does not hide the other", vercel.localLogin() === "jeton-fige");
      const v = fakeVercel({ teams: TEAMS });
      put(old, "config.json", { currentTeam: "team_a" }, 3600);
      put(recent, "config.json", { currentTeam: "team_b" }, 10);
      vercel.configure({ credential: () => TOKEN, options: { pollSeconds: 0, retryDelays: [0] }, projectDir: WORK, fetchImpl: v.fetch });
      const s = await vercel.scope();
      check("the space the tool is set to comes from its freshest file", s.chosen === true && s.id === "team_b" && s.source === "command line", JSON.stringify({ id: s.id, source: s.source }));
    } finally {
      for (const [k, val] of Object.entries(saved)) {
        if (val === undefined) delete process.env[k];
        else process.env[k] = val;
      }
      rmSync(data, { recursive: true, force: true });
    }
  }

  // ── 11b'. Adopting a project records its site under the neutral kind ───────
  // manifest.mjs adopt, run as a process against the fake served on the loopback: the site the
  // host tool's link names, with its provider, its space and the region read at the host.
  // Where the adoption goes through the facade: the person's harness, since step 3.
  if (HARNESS === "hypervibe") {
    const { serveFake } = await import(pathToFileURL(join(HERE, "fixtures", "fake-vercel.mjs")).href);
    const { spawn } = await import("node:child_process");
    const v = fakeVercel({ token: TOKEN, teams: TEAMS });
    const p = v.project({ name: "adopte", accountId: "team_b", region: "cdg1" });
    const server = await serveFake(v);
    const dir = project({
      ".vercel/project.json": { projectId: p.id, orgId: "team_b", projectName: "adopte" },
      ".hypervibe/stack.json": { host: { provider: "vercel", retryDelays: [0], noLocalCli: true } },
      ".env": "NEXT_PUBLIC_APP_URL=https://adopte-equipe-b.vercel.app\n",
    });
    try {
      const res = await new Promise((done) => {
        const child = spawn(process.execPath, [join(SCRIPTS, "manifest", "manifest.mjs"), "adopt", "--project-dir", dir], {
          env: { ...process.env, VERCEL_TOKEN: TOKEN, HYPERVIBE_HOST_API: server.url, HYPERVIBE_STACK_HOME: dir },
          windowsHide: true,
        });
        let stdout = "";
        child.stdout.on("data", (d) => (stdout += d));
        child.on("close", (status) => done({ status, stdout }));
      });
      let out = null;
      try {
        out = JSON.parse(res.stdout);
      } catch {
        out = null;
      }
      const site = (out?.found ?? []).map((f) => f.resource).find((r) => r.kind === "host-app");
      check("adopting a project records its site under the neutral kind, with its provider, space and region", site?.id === p.id && site.provider === "vercel" && site.scope === "team_b" && site.region === "cdg1", res.stdout.slice(0, 300));
      check("... and an address on the host's shared domain is never taken for a domain of the person's", !(out?.found ?? []).some((f) => f.resource.kind === "dns-zone"));
    } finally {
      await server.close();
    }
  }

  // ── 11b''. What the provider needs, said by its module ─────────────────────
  {
    const v = fakeVercel({ teams: TEAMS });
    const req = await cli(v, ["requirements"]);
    check("the facade says what the provider needs: its sheet, its command line, its credential and its shared domain", req.code === 0 && req.out.setup === "scripts/host/providers/vercel/SETUP.md" && existsSync(join(SCRIPTS, "..", req.out.setup)) && req.out.clis?.length > 0 && req.out.credential?.item && req.out.sharedDomain && (creds.KEPT_IN === "vault" ? Array.isArray(req.out.vaultWindow) : req.out.vaultWindow === null) && req.out.injectedEnv?.includes("VERCEL_URL"), JSON.stringify(req.out));
    // Decision 14 (R3, C3): every field of the vault item, the space recorded next to the key
    // included, which /start-hypervibe-code 8.b hands to the pipe that files the item in the organisation's vault.
    check("... and every field of its vault item, the space recorded next to the key as an identifier, where this harness keeps one (decision 14)", creds.KEPT_IN === "vault" ? req.out.itemFields === `${vercel.meta.secret.field}:secret,${vercel.meta.secret.spaceField}:text` : req.out.itemFields === null, JSON.stringify(req.out.itemFields));
    const sheet = readFileSync(join(SCRIPTS, "..", req.out.setup), "utf8");
    const anchors = [...sheet.matchAll(/\{#([a-z-]+)\}/g)].map((m) => m[1]);
    const cited = [...readFileSync(join(SCRIPTS, "host", "providers", "vercel", "index.mjs"), "utf8").matchAll(/#([a-z-]+)`/g)].map((m) => m[1]);
    check("every procedure the module points at exists in its sheet", cited.length > 0 && cited.every((a) => anchors.includes(a)), cited.filter((a) => !anchors.includes(a)).join(", "));
    // The amendment of 14/10/2026 (lot 8, step 5a): what a deployment reads of itself, for the
    // site's address a project's code computes (deploymentEnv). Only variables its host sets.
    const { isInjectedVar } = await load("host/contract.mjs");
    const toldRight = (meta) => {
      const d = meta?.deploymentEnv;
      if (d === undefined || d === null) return true;
      return Boolean(d.production && typeof d.production.value === "string" && d.production.value && isInjectedVar(meta, d.production.name) && isInjectedVar(meta, d.productionHost));
    };
    const scalewayMeta = (await load("host/providers/scaleway/index.mjs")).meta;
    check("what a deployment reads of itself names only variables its host sets (deploymentEnv), and the facade gives it", toldRight(vercel.meta) && vercel.meta.deploymentEnv?.production?.name === "VERCEL_ENV" && vercel.meta.deploymentEnv?.productionHost === "VERCEL_PROJECT_PRODUCTION_URL" && req.out.deploymentEnv?.productionHost === "VERCEL_PROJECT_PRODUCTION_URL" && toldRight(scalewayMeta) && !toldRight({ injectedEnv: ["PORT"], deploymentEnv: { production: { name: "NODE_ENV", value: "production" }, productionHost: "PORT" } }));
    // The administrator's harness writes no project's site address (no /seo there).
    if (HARNESS !== "hypervibe-enterprise-admin") {
      const { siteUrlSource } = await load("_site-url.mjs");
      const withHost = siteUrlSource(vercel.meta.deploymentEnv);
      const withoutHost = siteUrlSource(scalewayMeta.deploymentEnv ?? null);
      check("the site's address a project receives reads them, and only when its host declares them", withHost.includes("process.env.VERCEL_PROJECT_PRODUCTION_URL") && withHost.includes('process.env.VERCEL_ENV === "production"') && withoutHost.includes("process.env.NEXT_PUBLIC_APP_URL") && !/VERCEL/.test(withoutHost));
      const odd = siteUrlSource({ production: { name: "VERCEL_ENV", value: "production" }, productionHost: "X); evil(" });
      check("... a name that is not a variable's never reaches the generated file", !odd.includes("evil") && !/VERCEL/.test(odd));
    }
  }

  // ── 11c'. The organisation's callers go through the facade (step 4) ─────────
  if (HARNESS === "hypervibe-enterprise-admin") {
    const read = (rel) => readFileSync(join(SCRIPTS, rel), "utf8");
    const guard = read("check-name-collision.mjs");
    check("the administrator's name guard reads every site through the facade, with the organisation's token", /openHost\(/.test(guard) && /listApps\(\)/.test(guard) && !/vercel-team\.mjs|api\.vercel\.com/.test(guard));
    const quotas = read("quotas-fetch.mjs");
    check("the administrator's /quotas reads the host through its facade, opened with the other keys", /openHost\(\{ projectDir: process\.cwd\(\), eager: true \}\)/.test(quotas) && /module\.quotas\(\)/.test(quotas) && !/vercel-team\.mjs|api\.vercel\.com/.test(quotas));
    check("... and names the plan as the module does, never one host's plans written in the report (final review, 3.19)", !/"hobby"|"enterprise"|Hobby \(gratuit\)/.test(quotas) && /const plan = q\.planName \?\? q\.plan;/.test(quotas));
    const deps = read("check-deps.mjs");
    check("the administrator's check-deps designates the site and reads the host through the facade", /appOf\(st\)/.test(deps) && /readVars\(st, "production"\)/.test(deps) && !/vercel env pull|\.vercel\/project\.json/.test(deps));
    const audit = read("audit-clis.mjs");
    check("the administrator's tool audit takes the host's tools from its module", /requirements\(\)\.clis/.test(audit) && !/vercel whoami/.test(audit));
    const upp = read("update-privacy-policy.mjs");
    check("the host's privacy entry is not in the administrator's catalogue: its module supplies it", !/^  vercel: \{/m.test(upp) && /host\.mjs subprocessor --apply/.test(upp));
    const { CATALOG } = await load("rules/rules.mjs");
    const { shortSha } = await load("rules/managed-block.mjs");
    const older = "Ne jamais faire de `git push` ou de déploiement Vercel sans accord explicite de l'utilisateur dans le chat. Seule exception : le tout premier `/bootstrap` qui inclut un déploiement initial pour valider l'infrastructure du projet.";
    const rule = CATALOG.find((r) => r.id === "no-push-without-consent");
    check("the organisation's older no-push wording is still recognised, by its fingerprint", (rule?.previousShas ?? []).includes(shortSha(older)) && !JSON.stringify(rule).includes("Vercel"));
    // The skills: the helpers that spoke to the host directly are gone, and nothing calls them.
    check("the administrator's helpers that spoke to the host directly are gone", !existsSync(join(SCRIPTS, "vercel-team.mjs")) && !existsSync(join(SCRIPTS, "vercel-plan.mjs")));
    const skill = (name) => readFileSync(join(SCRIPTS, "..", "skills", name, "SKILL.md"), "utf8");
    check("... the Worker's addresses repointed by the facade, the helper of 2.3.4 gone", /host\.mjs" retarget/.test(skill("add-domain")) && !existsSync(join(SCRIPTS, "vercel", "own-address.mjs")));
    // The start skill bears the plugin's name since the adoption (15/12/2026): found as Claude finds it.
    const start = readFileSync(join(startSkillDir(join(SCRIPTS, "..")), "SKILL.md"), "utf8");
    check("/start-hypervibe-code has the organisation's space chosen and recorded, and reads the plan, through the facade", /host\.mjs" scope --sites/.test(start) && /host\.mjs" scope --set/.test(start) && /host\.mjs" limits/.test(start));
    const del = skill("delete-project");
    // Decision 5 of the Enterprise plan (24/11/2026): the archiving suspends the site, never
    // destroys it; only the definitive deletion does, after its own question (Step 7).
    const seventh = del.search(/^## Step 7 /m);
    const archiving = seventh > 0 ? del.slice(0, seventh) : del;
    check("/delete-project finds the site in the organisation's space and suspends it by its identifier", /host\.mjs" sites --name/.test(del) && /host\.mjs" suspend --site/.test(archiving) && !/host\.mjs" destroy/.test(archiving));
    check("... and destroys it only at the definitive deletion, by its identifier", !/host\.mjs" destroy/.test(del) || (seventh > 0 && /host\.mjs" destroy --site <id>/.test(del.slice(seventh))));
    const dom = skill("add-domain");
    check("/add-domain takes the DNS records from the host, never writes an address of the host by hand", /host\.mjs" domain attach/.test(dom) && /host\.mjs" domain status/.test(dom) && !/76\.76\.21\.21|vercel-dns\.com/.test(dom));
  }

  // ── 11c. The callers go through the facade ─────────────────────────────────
  // Each harness is rewired in its own step: the person's in step 3, the organisation's in step 4.
  if (HARNESS === "hypervibe") {
    const read = (rel) => readFileSync(join(SCRIPTS, rel), "utf8");
    const guard = read("check-name-collision.mjs");
    check("the name guard of /bootstrap reads every site of every space, through the facade", /openHost\(/.test(guard) && /listApps\(\)/.test(guard));
    const quotas = read("quotas-fetch.mjs");
    check("/quotas reads the host through its facade, never a reader of its own", /openHost\(/.test(quotas) && !/loadAuthToken|com\.vercel\.cli|api\.vercel\.com/.test(quotas));
    // fetchHost takes the host already opened since R5c (the corrective's cost, held by
    // test-quotas-buckets-cost.mjs): read from its name, whatever its parameters.
    const hostPart = quotas.slice(quotas.indexOf("async function fetchHost("), quotas.indexOf("\n}\n", quotas.indexOf("async function fetchHost(")));
    check("... names the plan as the module does, never one host's plans, and says a closed vault as such, never a host out of reach (final review, 3.19)", !/"hobby"|"enterprise"|Hobby \(gratuit\)/.test(quotas) && /const plan = q\.planName \?\? q\.plan;/.test(hostPart) && /if \(e\?\.code === 2 \|\| e\?\.code === 3\) return svc\("host", "Hébergement", false, \[\], "Coffre-fort verrouillé/.test(hostPart));
    const boot = read("bootstrap-init.mjs");
    check("/bootstrap creates, links and deploys the site through the facade", /hostCli\(\["create"/.test(boot) && /linkFolder\(/.test(boot) && /module\.deploy\(/.test(boot) && /module\.waitFor\(/.test(boot));
    check("... and never composes the site's address from its name", !/\.vercel\.app/.test(boot) && !/capture\("vercel|run\("vercel/.test(boot));
    // The address the host gave goes to the host only: the local .env keeps the development address
    // of the earlier push, and a test run on the person's machine comes back to it (decision 3 of the
    // pass before lot 9; final review 3.2, 8.5: it was rewritten with the production one).
    const fix = boot.slice(boot.indexOf("function fixAppUrl()"), boot.indexOf("\n}\n", boot.indexOf("function fixAppUrl()")));
    check("/bootstrap pushes the site's address to the host only, production and preview: the local .env keeps the development address (decision 3)", fix.length > 0 && /"--target=production,preview"/.test(fix) && /"--no-local"/.test(fix));
    check("the helpers that knew the host outside its module are gone", !existsSync(join(SCRIPTS, "_vercel-auth.mjs")) && !existsSync(join(SCRIPTS, "_vercel-projects.mjs")));

    // The rules and the CLAUDE.md a project receives: its host named by its module, and an
    // installed copy of an older wording (which named the host) still recognised.
    const { CATALOG } = await load("rules/rules.mjs");
    const { shortSha } = await load("rules/managed-block.mjs");
    const older = "Ne jamais faire de `git push` ou de déploiement Vercel sans accord explicite de l'utilisateur dans le chat. Seule exception : le tout premier `/bootstrap` qui inclut un déploiement initial pour valider l'infrastructure du projet.";
    check("an installed older wording of the no-push rule is still recognised, by its fingerprint", (CATALOG.find((r) => r.id === "no-push-without-consent")?.previousShas ?? []).includes(shortSha(older)));
    const { render } = await load("_render.mjs");
    const { deploySection } = await load("host/deploy-section.mjs");
    const core = render("bootstrap/claude-md-core.md", { PROJECT_NAME: "atelier", DESCRIPTION: "Un atelier.", HOST_NAME: "Hôte-de-recette", DEPLOY: deploySection({ displayName: "Hôte-de-recette", selfBuilds: false }) });
    check("the CLAUDE.md a project receives names its host through the module, and composes no address", core.includes("Hôte-de-recette") && !/vercel/i.test(core));
    // Its Deploy section says how THIS project goes online (3.5.0 beta, 30/11/2026): a push where
    // a push deploys, publish.mjs where the host builds from this machine, and never "a push
    // deploys" there.
    const selfBuilt = render("bootstrap/claude-md-core.md", { PROJECT_NAME: "atelier", DESCRIPTION: "Un atelier.", HOST_NAME: "Hôte-de-recette", DEPLOY: deploySection({ displayName: "Hôte-de-recette", selfBuilds: true }) });
    check("where a push deploys, the CLAUDE.md says so", /`git push` déclenche le déploiement automatique chez Hôte-de-recette/.test(core));
    check("where the host builds from this machine, it says a push publishes nothing and names publish.mjs", /ne met rien en ligne/.test(selfBuilt) && /scripts\/host\/publish\.mjs/.test(selfBuilt) && !/déclenche le déploiement automatique/.test(selfBuilt));
    check("/bootstrap writes the section from the host's own answer", /DEPLOY: deploySection\(st\)/.test(boot));
    const known = JSON.parse(readFileSync(join(SCRIPTS, "..", "templates", "delete-project", "known-env-vars.json"), "utf8")).vars;
    check("the variables the host sets itself are declared by its module, not by the generic list", vercel.meta.injectedEnv.includes("VERCEL_URL") && !known.some((k) => /^VERCEL/.test(k)) && /meta\.injectedEnv/.test(read("delete-project/discover-resources.mjs")));
    // The amendment of 04/10/2026: a host that keeps adding its own variables declares them by
    // their prefix too, and one function reads both lists (the 3.3.11 set every VERCEL_* aside).
    const { isInjectedVar } = await load("host/contract.mjs");
    check("a variable of the host's prefix is the host's, one it never listed included", vercel.meta.injectedEnvPrefixes?.includes("VERCEL_") && isInjectedVar(vercel.meta, "VERCEL_OIDC_TOKEN") && isInjectedVar(vercel.meta, "VERCEL_GIT_COMMIT_AUTHOR_LOGIN") && isInjectedVar(vercel.meta, "VERCEL"));
    check("... and nothing else is: neither a project's own variable nor one of another host", !isInjectedVar(vercel.meta, "STRIPE_SECRET_KEY") && !isInjectedVar(vercel.meta, "MY_VERCEL_KEY") && !isInjectedVar({ injectedEnv: ["PORT"] }, "VERCEL_URL") && !isInjectedVar(undefined, "VERCEL_URL"));
    check("the inventory and the privacy audit read both lists through it", /isInjectedVar\(hostSt\?\.module\.meta/.test(read("delete-project/discover-resources.mjs")) && /isInjectedVar\(hostMeta, name\)/.test(read("rgpd-audit.mjs")));
  }

  // ── 11c''. The collaborator's /bootstrap: one path, the host behind its facade ─
  // Its personal path (a repository created, the host's command line, a local build, a first
  // deployment) was refused at the door since the organisation's harness exists: it left the file,
  // with the helpers only it used (lot 5, step 6).
  if (HARNESS === "hypervibe-enterprise-collab") {
    const read = (rel) => readFileSync(join(SCRIPTS, rel), "utf8");
    const boot = read("bootstrap-init.mjs");
    check("the collaborator's /bootstrap has one path: no repository to create, no command line of the host, no local build", !/STEPS_PERSO|gh repo create|vercelLink|localBuild/.test(boot) && /hostCli\(\["runtime"/.test(boot));
    check("... and never composes the site's address from its name", !/\.vercel\.app/.test(boot) && !/capture\("vercel|run\("vercel/.test(boot));
    check("... and says a privacy entry whose region the manifest does not record, never a default region (3.7)", /if \(!out\.regionSource\) \{/.test(boot) && !/regionSource === "default"/.test(boot));
    check("the collaborator's helpers that knew the host outside its module are gone", !existsSync(join(SCRIPTS, "_vercel-auth.mjs")) && !existsSync(join(SCRIPTS, "vercel", "parse-deploy-output.mjs")));
    const { render } = await load("_render.mjs");
    // Its Deploy section, as the person's (decision of the author, 01/12/2026): the organisation's
    // way, from this computer with the project's publishing key, or through the repository.
    const { deploySection } = await load("host/deploy-section.mjs");
    const viaRepo = render("bootstrap/claude-md-core.md", { PROJECT_NAME: "atelier", DESCRIPTION: "Un atelier.", HOST_NAME: "Hôte-de-recette", DEPLOY: deploySection({ displayName: "Hôte-de-recette", selfBuilds: false, organisation: true }) });
    const fromHere = render("bootstrap/claude-md-core.md", { PROJECT_NAME: "atelier", DESCRIPTION: "Un atelier.", HOST_NAME: "Hôte-de-recette", DEPLOY: deploySection({ displayName: "Hôte-de-recette", selfBuilds: true, organisation: true }) });
    const core = viaRepo;
    check("the CLAUDE.md a collaborator's project receives names its host through the module, and composes no address", core.includes("Hôte-de-recette") && !/vercel/i.test(core) && !/placeholder/.test(core));
    check("... its Deploy section written by deploy-section.mjs, from the organisation's way of publishing (publishesHere), never a fixed text", /## Deploy\n\{\{DEPLOY\}\}/.test(readFileSync(join(SCRIPTS, "..", "templates", "bootstrap", "claude-md-core.md"), "utf8")) && /DEPLOY: deploySection\(\{ displayName: host\.displayName, selfBuilds: publishes === "computer", organisation: true \}\)/.test(boot) && /publishesHere\(\)/.test(boot));
    check("... through the repository: a branch to a preview, main to production for whoever may publish, no key of the host on this computer", /met en ligne une prévisualisation chez Hôte-de-recette/.test(viaRepo) && /`main` part en production, et seulement pour qui peut publier/.test(viaRepo) && !/publish\.mjs/.test(deploySection({ displayName: "Hôte-de-recette", selfBuilds: false, organisation: true })));
    check("... from this computer: a push publishes nothing, publish.mjs with the project's publishing key the administrator serves", /ne met rien en ligne chez Hôte-de-recette/.test(fromHere) && /scripts\/host\/publish\.mjs/.test(fromHere) && /clé de publication du projet/.test(fromHere) && /\/pull-project-secrets/.test(fromHere) && !/prévisualisation/.test(deploySection({ displayName: "Hôte-de-recette", selfBuilds: true, organisation: true })));
    check("... and a person's text does not move", deploySection({ displayName: "H", selfBuilds: false }) === "`git push` déclenche le déploiement automatique chez H. Ne jamais déployer à la main avec l'outil de l'hébergeur." && !/clé de publication/.test(deploySection({ displayName: "H", selfBuilds: true })));
    const { CATALOG } = await load("rules/rules.mjs");
    const { shortSha } = await load("rules/managed-block.mjs");
    const older = "Ne jamais faire de `git push` ou de déploiement Vercel sans accord explicite de l'utilisateur dans le chat. Seule exception : le tout premier `/bootstrap` qui inclut un déploiement initial pour valider l'infrastructure du projet.";
    const rule = CATALOG.find((r) => r.id === "no-push-without-consent");
    check("the collaborator's older no-push wording is still recognised, by its fingerprint", (rule?.previousShas ?? []).includes(shortSha(older)) && !JSON.stringify(rule).includes("Vercel"));
    const deps = read("check-deps.mjs");
    const snapshot = read("save-project/build-snapshot.mjs");
    check("the older workflows a project may carry are the host modules' (check-deps, save-project)", /legacyWorkflows\(\)/.test(deps) && /legacyWorkflows\(\)/.test(snapshot) && !/vercel/i.test(deps + snapshot));
  }

  // ── 11d. The host's application on the forge, asked by /start-hypervibe-code (3.3.8) ──────
  // The link connectRepository makes goes through it: /start-hypervibe-code checks it before any project. Vercel's
  // answer read on 30/09/2026: one entry per account where it is installed, a teamId refused.
  {
    const ns = (o) => ({ provider: "github", id: 11, installationId: 4242, isAccessRestricted: false, ownerType: "user", slug: "atelier", name: "atelier", ...o });
    const v = fakeVercel({ teams: TEAMS, gitNamespaces: [ns({ slug: "Atelier" }), ns({ slug: "une-orga", ownerType: "team", installationId: 77, isAccessRestricted: true }), ns({ slug: "a-renouveler", requireReauth: true })] });
    const mod = direct(v);
    const ok = await mod.repositoryApp({ provider: "github", account: "atelier" });
    const asked = v.calls.filter((c) => c.path === "/v1/integrations/git-namespaces");
    check("the host's application installed on the account, every repository: installed (the account matched whatever its case)", ok.state === "installed" && ok.account === "Atelier", JSON.stringify(ok));
    check("... asked of the account itself, never of a team (the host refuses a teamId there)", asked.length === 1 && asked[0].query.provider === "github" && !("teamId" in asked[0].query), JSON.stringify(asked));
    const org = await mod.repositoryApp({ provider: "github", account: "une-orga" });
    check("restricted on an organisation: the installation it read, and the procedure (the page is the forge's)", org.state === "restricted" && org.installationId === 77 && org.ownerType === "team" && org.configureUrl === undefined && /#repository-app$/.test(org.procedure ?? ""), JSON.stringify(org));
    const renew = await mod.repositoryApp({ provider: "github", account: "a-renouveler" });
    check("... a connection the host asks to renew too", renew.state === "restricted" && renew.ownerType === "user" && renew.installationId === 4242, JSON.stringify(renew));
    // The page is the forge's own: the default forge's module says it (lot 7, 5e).
    const forgeFacade = (await (await load("forge/forge.mjs")).defaultForge()).module;
    check("the forge gives the page where an installation is set: an organisation's, a person's own", forgeFacade.appInstallationPage({ account: "une-orga", ownerType: "team", installationId: 77 }) === "https://github.com/organizations/une-orga/settings/installations/77" && forgeFacade.appInstallationPage({ account: "a", ownerType: "user", installationId: 4242 }) === "https://github.com/settings/installations/4242" && forgeFacade.appInstallationPage({ account: "a", ownerType: "user" }) === "https://github.com/settings/installations");
    const noForge = await mod.repositoryApp({ account: "atelier" });
    check("the forge not named: not verifiable, the host never asked", noForge.state === "unknown" && !noForge.installUrl);
    const none = await mod.repositoryApp({ provider: "github", account: "personne" });
    check("not installed on that account: missing, with the host's own import screen and its application's name on the forge", none.state === "missing" && none.installUrl === "https://vercel.com/new" && none.appName === "vercel", JSON.stringify(none));
    // vercel.com/integrations/<forge> is a marketplace listing anybody can publish under the forge's
    // name (13/12/2026: a third party's unreviewed integration called "github"). No state gives it.
    const everyState = [none, noForge, await mod.repositoryApp({ provider: "github", account: null }), await mod.repositoryApp({ provider: "gitlab", account: "personne" }), await mod.repositoryApp({ provider: "github", account: "atelier" })];
    check("no state sends a person to an address composed from the forge's name: never vercel.com/integrations/<forge>", everyState.every((a) => !/\/integrations\//.test(String(a.installUrl ?? ""))) && !/vercel\.com\/integrations\/\$\{|"https:\/\/vercel\.com\/integrations/.test(readFileSync(join(SCRIPTS, "host", "providers", "vercel", "index.mjs"), "utf8")), JSON.stringify(everyState.map((a) => a.installUrl)));
    // The host's page for the forge led to GitHub's home page (13/11/2026); the
    // forge's own page that installs the application worked at once. The page is the forge's.
    check("the forge gives the page that installs an application not installed yet, and none for a name it cannot use", forgeFacade.appInstallationPage({ account: "personne", app: "vercel" }) === "https://github.com/apps/vercel/installations/new" && !String(forgeFacade.appInstallationPage({ account: "a", ownerType: "user", app: "../x" })).includes("/apps/"));
    const gitlabForge = await import(pathToFileURL(join(SCRIPTS, "forge", "providers", "gitlab", "index.mjs")).href);
    check("... a forge with no installation of an application of its own gives none (the host's page stays)", gitlabForge.appInstallationPage({ account: "a", app: "vercel" }) === null && typeof gitlabForge.appInstallationPage({ account: "a", installationId: 1 }) === "string");
    const before = v.calls.length;
    const nobody = await mod.repositoryApp({ provider: "github", account: null });
    check("the forge's account not known: not verifiable, and the host never asked", nobody.state === "unknown" && v.calls.length === before);
    v.fail("GET", /^\/v1\/integrations\/git-namespaces$/, 403, { times: 1 });
    const refused = await mod.repositoryApp({ provider: "github", account: "atelier" });
    check("a key the host refuses: not verifiable, said why, never installed", refused.state === "unknown" && /refused/.test(refused.reason ?? ""), JSON.stringify(refused));

    const facade = await cli(v, ["repository-app", "--account", "atelier"], { dir: project() });
    check("the facade's command answers without any site, for the account given", facade.code === 0 && facade.out.state === "installed" && facade.out.provider === "vercel", JSON.stringify(facade.out));
    const restrictedHere = await cli(v, ["repository-app", "--account", "une-orga"], { dir: project() });
    check("... and, for a restricted one, the forge's page where it is set", restrictedHere.out.state === "restricted" && restrictedHere.out.configureUrl === "https://github.com/organizations/une-orga/settings/installations/77", JSON.stringify(restrictedHere.out));
    const missingHere = await cli(v, ["repository-app", "--account", "personne"], { dir: project() });
    check("... and, for a missing one, the forge's own page that installs the host's application", missingHere.code === 0 && missingHere.out.state === "missing" && missingHere.out.installUrl === "https://github.com/apps/vercel/installations/new", JSON.stringify(missingHere.out));
    const empty = await cli(v, ["repository-app", "--account", ""], { dir: project() });
    check("... an account's name that could not be read: not verifiable, never an error", empty.code === 0 && empty.out.state === "unknown", JSON.stringify(empty.out));
    check("... and even then the page given is the forge's own, as for an application already installed", empty.out.installUrl === "https://github.com/apps/vercel/installations/new" && facade.out.installUrl === "https://github.com/apps/vercel/installations/new", JSON.stringify({ empty: empty.out.installUrl, installed: facade.out.installUrl }));
    const noApp = Object.fromEntries(Object.entries(vercel).filter(([k]) => k !== "repositoryApp"));
    const calls = v.calls.length;
    const unsupportedHere = await host.runCli(["repository-app", "--account", "atelier", "--project-dir", project()], { module: noApp, options: OPTS, credential: () => TOKEN, fetchImpl: v.fetch });
    check("a host whose module has no such application says so (not supported), and nothing is asked", unsupportedHere.code === EXIT.UNSUPPORTED && v.calls.length === calls, JSON.stringify(unsupportedHere));
    const scw = await import(pathToFileURL(join(SCRIPTS, "host", "providers", "scaleway", "index.mjs")).href);
    check("... which is Scaleway's case: it links no repository, its sheet says why", typeof scw.repositoryApp !== "function" && /#one-path$/.test(scw.meta.unsupported?.repositoryApp ?? ""));
  }

  // ── 12. Which site is the project's (rule 5) ──────────────────────────────
  {
    const v = fakeVercel({ teams: TEAMS });
    const p = v.project({ name: "designe", accountId: "team_a" });
    const byManifest = await cli(v, ["find"], { dir: project(manifest([{ kind: "host-app", name: "designe", id: p.id, provider: "vercel", scope: "team_a" }])) });
    check("the manifest designates the site first", byManifest.code === 0 && byManifest.out.app.id === p.id && byManifest.out.from === "manifest");
    const legacy = await cli(v, ["find"], { dir: project(manifest([{ kind: "vercel-project", id: p.id, orgId: "team_a" }])) });
    check("a manifest written before the contract is read as it is", legacy.code === 0 && legacy.out.app.id === p.id && legacy.out.from === "manifest", JSON.stringify(legacy.out));
    const linked = await cli(v, ["find"], { dir: project({ ".vercel/project.json": { projectId: p.id, orgId: "team_a" } }) });
    check("then the link the host's own tool left in the folder", linked.code === 0 && linked.out.app.id === p.id && linked.out.from === "local link");
    const nothing = await cli(v, ["find"], { dir: project() });
    check("nothing recorded nor linked: code 4, asking for the exact name", nothing.code === EXIT.NOT_FOUND && /--name/.test(nothing.out.error));
    const named = await cli(v, ["find", "--name", "designe"], { dir: project() });
    check("... and by its exact name when given", named.code === 0 && named.out.from === "name");
    const broken = await cli(v, ["find"], { dir: project({ ".hypervibe/resources.json": "{ pas du json" }) });
    check("an unreadable manifest stops everything: the wrong site could answer", broken.code === EXIT.ERROR && /unreadable/.test(broken.out.error));
    const dir = project();
    const chosen = await host.runCli(["use", "vercel", "--project-dir", dir]);
    check("choosing the host of a project writes its stack manifest", chosen.code === 0 && JSON.parse(readFileSync(join(dir, ".hypervibe", "stack.json"), "utf8")).host === "vercel");
    const unknown = await host.runCli(["use", "nulle-part", "--project-dir", dir]);
    check("a host this harness does not ship is refused (code 7)", unknown.code === EXIT.NOT_CONFIGURED);
    // The same host chosen again keeps the space /bootstrap recorded with it; another starts afresh
    // (final review, 3.20).
    const spaced = project({ ".hypervibe/stack.json": { host: { provider: "vercel", scope: "team_x" }, db: "neon" } });
    const again = await host.runCli(["use", "vercel", "--project-dir", spaced]);
    const kept = JSON.parse(readFileSync(join(spaced, ".hypervibe", "stack.json"), "utf8"));
    check("the same host chosen again keeps the space recorded with it, and the other capabilities", again.code === 0 && kept.host?.provider === "vercel" && kept.host?.scope === "team_x" && kept.db === "neon", JSON.stringify(kept));
    const other = await host.runCli(["use", "scaleway", "--project-dir", spaced]);
    const moved = JSON.parse(readFileSync(join(spaced, ".hypervibe", "stack.json"), "utf8"));
    check("... another host starts afresh, nothing of the former's space carried over", other.code === 0 && moved.host === "scaleway", JSON.stringify(moved));
    // Beta 2 (26/11/2026): the visitor's address file is rewritten for the host chosen.
    // A harness that makes no site (the administrator's) ships no _client-ip.mjs: nothing to rewrite.
    const ipScript = join(SCRIPTS, "_client-ip.mjs");
    const ip = existsSync(ipScript) ? await import(pathToFileURL(ipScript).href) : null;
    if (ip) {
    const withIp = project({ ".hypervibe/stack.json": { host: "scaleway" } });
    ip.ensureClientIp(withIp, { clientAddress: await ip.hostClientAddress(withIp) });
    const ipBefore = readFileSync(join(withIp, ip.CLIENT_IP_FILE), "utf8");
    const toVercel = await host.runCli(["use", "vercel", "--project-dir", withIp]);
    const ipAfter = readFileSync(join(withIp, ip.CLIENT_IP_FILE), "utf8");
    check("changing a project's host rewrites its visitor's address file for the new host (26/11)", toVercel.code === 0 && toVercel.out.clientIp?.[0]?.written === "updated" && ipAfter !== ipBefore && ip.clientIpState(withIp, { clientAddress: await ip.hostClientAddress(withIp) }).state === "current", JSON.stringify(toVercel.out));
    const noIp = await host.runCli(["use", "vercel", "--project-dir", project()]);
    check("... and a project without that file is left as it is", noIp.code === 0 && noIp.out.clientIp === undefined);
    }
  }

  // ── 12a. The facade says every verb it answers, and gives a module's lines under their key
  //        (final review, 3.21) ───────────────────────────────────────────────────────────────
  {
    const src = readFileSync(join(SCRIPTS, "host", "host.mjs"), "utf8");
    const header = src.slice(0, src.indexOf("\nimport "));
    const usage = /Usage: host\.mjs <([a-z|-]+)>/.exec(src)?.[1]?.split("|") ?? [];
    const verbs = [...new Set([...[...src.matchAll(/^ {6}case "([a-z-]+)":/gm)].map((m) => m[1]), ...[...src.matchAll(/if \(cmd === "([a-z-]+)"\)/g)].map((m) => m[1])])];
    const unsaid = verbs.filter((v) => !new RegExp(`node host\\.mjs [^\\n]*(?<![a-z-])${v}(?![a-z-])`).test(header) || !usage.includes(v));
    check(`each verb of the facade is in its header and in its usage (${verbs.length} verbs)`, verbs.length >= 25 && unsaid.length === 0, unsaid.join(", "));
    const v = fakeVercel({ teams: TEAMS });
    const lines = await cli(v, ["rules"], { dir: project() });
    check("... and a module's lines come under their own key, never spread as \"0\", \"1\"", lines.code === 0 && Array.isArray(lines.out.rules) && !("0" in lines.out), JSON.stringify(lines.out));
    const stale = [];
    for (const rel of ["scripts/host/providers/vercel/index.mjs", "scripts/host/providers/scaleway/index.mjs", "scripts/host/providers/scaleway/SETUP.md"]) {
      const t = readFileSync(join(SCRIPTS, "..", rel), "utf8");
      if (/the next step of the lot|when the harness's own texts? (?:is|are) rewired|not yet tried on a real account|before a trial on a real account|_outils\//.test(t)) stale.push(`${rel}: a step's remains`);
      if (/Redéploiement|`\/pull-env-vars`/.test(t)) stale.push(`${rel}: French in an English sheet, or a skill named as the person's`);
    }
    check("the host's modules and Scaleway's sheet carry no remains of a step nor a French word (final review, 3.21)", stale.length === 0, stale.join(" | "));
  }

  // ── 12b. The spaces the key sees, their sites, a site designated by its identifier ──
  {
    const v = fakeVercel({ teams: TEAMS });
    const a1 = v.project({ name: "vitrine", accountId: "team_a" });
    v.project({ name: "vitrine", accountId: "team_b" });
    const b2 = v.project({ name: "vitrine-web", accountId: "team_b" });
    const b3 = v.project({ name: "boutique", accountId: "team_b" });
    const counted = await cli(v, ["scope", "--sites"], { dir: project() });
    const count = (id) => counted.out.candidates?.find((c) => c.id === id)?.sites;
    check("each space the key sees comes with the number of its sites, to recognise the organisation's", counted.code === 0 && counted.out.chosen === false && count("team_a") === 1 && count("team_b") === 3, JSON.stringify(counted.out.candidates));
    const everywhere = await cli(v, ["sites", "--name", "vitrine"], { dir: project() });
    check("while no space is chosen, a name is looked for in every space, and the spaces are said", everywhere.code === 0 && everywhere.out.searched === "every space" && everywhere.out.sites.length === 2 && everywhere.out.candidates?.length === 2, JSON.stringify(everywhere.out));
    const inB = await cli(v, ["sites", "--name", "absent,vitrine-web"], { dir: project(), options: { defaultScope: () => "team_b" } });
    check("in the chosen space, the first name given that exists (a variant after the name)", inB.code === 0 && inB.out.searched === "space" && inB.out.space?.id === "team_b" && inB.out.sites.length === 1 && inB.out.sites[0].id === b2.id, JSON.stringify(inB.out));
    const none = await cli(v, ["sites", "--name", "nulle-part"], { dir: project(), options: { defaultScope: () => "team_b" } });
    check("... none is an empty list, after a listing that succeeded", none.code === 0 && none.out.sites.length === 0);
    v.fail("GET", /^\/v9\/projects$/, 500);
    const broken = await cli(v, ["sites", "--name", "vitrine"], { dir: project(), options: { defaultScope: () => "team_b" } });
    check("... and a listing that fails is an error, never \"no site\" (rule 4)", broken.code === EXIT.ERROR);

    const elsewhere = project(manifest([{ kind: "host-app", name: "boutique", id: b3.id, provider: "vercel", scope: "team_b" }]));
    const found = await cli(v, ["find", "--site", a1.id, "--space", "team_a"], { dir: elsewhere });
    check("a site designated by its identifier is that one, whatever the folder's manifest records", found.code === 0 && found.out.app.id === a1.id && found.out.from === "id", JSON.stringify(found.out));
    const wrongName = await cli(v, ["suspend", "--site", a1.id, "--space", "team_a", "--confirm", "boutique"], { dir: elsewhere });
    check("... suspended only with its own name repeated", wrongName.code === EXIT.ERROR && v.projects.find((p) => p.id === a1.id).paused === false);
    const paused = await cli(v, ["suspend", "--site", a1.id, "--space", "team_a", "--confirm", "vitrine"], { dir: elsewhere });
    check("... and then suspended, read back at the host", paused.code === 0 && paused.out.suspended === true && v.projects.find((p) => p.id === a1.id).paused === true, JSON.stringify(paused.out));
    // The folder records the boutique; the vitrine is designated: its addresses only are repointed.
    v.alias("vitrine-a1.vercel.app", a1.id);
    v.alias("boutique-b3.vercel.app", b3.id);
    const retargeted = await cli(v, ["retarget", "--site", a1.id, "--space", "team_a", "--to-origin", "https://vitrine.example.com"], { dir: elsewhere, stdin: "URL=https://vitrine-a1.vercel.app/api\nAUTRE=https://boutique-b3.vercel.app\n" });
    check("retarget repoints the addresses of the site designated by its identifier, not the folder's", retargeted.code === 0 && retargeted.out.app?.id === a1.id && retargeted.out.text === "URL=https://vitrine.example.com/api\nAUTRE=https://boutique-b3.vercel.app\n", JSON.stringify(retargeted.out));
    const sharedDir = project(manifest([{ kind: "host-app", name: "boutique", id: b3.id, shared: true, provider: "vercel", scope: "team_b" }]));
    const sharedById = await cli(v, ["suspend", "--site", b3.id, "--confirm", "boutique"], { dir: sharedDir });
    check("... never a site the folder declares shared, even designated by its identifier", sharedById.code === EXIT.ERROR && v.projects.find((p) => p.id === b3.id).paused === false);

    const writes = [];
    const writeVault = (item, fields, opts) => {
      writes.push({ item, fields, opts });
      return "updated";
    };
    const unknown = await cli(v, ["scope", "--set", "team_zz"], { dir: project(), writeVault });
    check("a space the key does not see is never recorded", unknown.code === EXIT.ERROR && /team_zz/.test(unknown.out.error ?? "") && writes.length === 0);
    const set = await cli(v, ["scope", "--set", "team_b"], { dir: project(), writeVault });
    if (typeof creds.recordSpace === "function") {
      const f = writes[0]?.fields?.[0];
      check("the organisation's space is recorded next to its key, as a setting (never a secret)", set.code === 0 && set.out.id === "team_b" && writes.length === 1 && writes[0].item === vercel.meta.secret.item && f?.name === vercel.meta.secret.spaceField && f.value === "team_b" && f.type === "text", JSON.stringify({ out: set.out, writes }));
    } else {
      check("the person's harness records no space next to the key (6): each project's manifest does", set.code === EXIT.UNSUPPORTED && writes.length === 0, JSON.stringify(set.out));
    }
  }

  // ── 12c. An organisation's side: a key limited to ONE site, the CI's script, one path (rules 1, 9)
  {
    const v = fakeVercel({ teams: TEAMS });
    const p = v.project({ name: "equipe", accountId: "team_a", link: { type: "github", repoId: 9, org: "org", repo: "equipe" } });
    const neighbour = v.project({ name: "voisin", accountId: "team_a" });
    const mod = direct(v);
    const app = { id: p.id, name: "equipe", scope: "team_a" };
    const seen = await mod.projectAccess(app, { inspect: true });
    check("inspecting a site's access makes nothing, and says none is in place", seen.inPlace === false && seen.variables.length === 0 && v.tokens.length === 0);
    const first = await mod.projectAccess(app);
    const vars = Object.fromEntries(first.variables.map((x) => [x.name, x]));
    check("a key limited to THIS site is made, under the neutral names the workflows read (rule 9)", v.tokens.length === 1 && v.tokens[0].projectId === p.id && vars.HOST_TOKEN?.secret === true && vars.HOST_TOKEN.value === v.tokens[0].bearer && vars.HOST_SPACE?.value === "team_a" && vars.HOST_SITE?.value === p.id && first.previousKeys === 0, JSON.stringify(Object.keys(vars)));
    check("... named after the site's identifier, without an expiry", v.tokens[0].name.startsWith(`hvci-${p.id}-`) && v.tokens[0].expiresAt === null && first.expiresAt === null);
    const again = await mod.projectAccess(app);
    check("a key in place is never read again, nor made twice, without `rotate`", again.existing === true && again.variables.length === 0 && v.tokens.length === 1);
    const ids = (a) => Object.fromEntries((a?.identifiers ?? []).map((x) => [x.name, x.value]));
    check("... and still gives the site's space and identifier, never as secrets (a key made by hand needs them too)", ids(again).HOST_SPACE === "team_a" && ids(again).HOST_SITE === p.id && again.identifiers.every((x) => x.secret === false));
    const scoped = async (path) => (await v.fetch(`https://api.vercel.com${path}`, { headers: { Authorization: `Bearer ${vars.HOST_TOKEN.value}` } })).status;
    check("... it opens its own site, and is refused another site, the account and its keys", (await scoped(`/v9/projects/${p.id}?teamId=team_a`)) === 200 && (await scoped(`/v9/projects/${neighbour.id}?teamId=team_a`)) === 403 && (await scoped("/v2/user")) === 404 && (await scoped("/v6/user/tokens")) === 403);
    const rotated = await mod.projectAccess(app, { rotate: true });
    check("rotating makes a NEW key next to the one in service", v.tokens.length === 2 && rotated.previousKeys === 1 && rotated.bearers.length === 2);
    const cleaned = await mod.removeProjectAccess(app, { oldKeysOnly: true });
    check("... and only then are the old ones removed: the newest stays", v.tokens.length === 1 && v.tokens[0].bearer === rotated.variables[0].value && cleaned.removed.length === 1 && cleaned.kept.length === 1);
    const taken = await mod.projectAccess(app, { rotate: true });
    await taken.takeBack();
    check("a key that could not be filed is taken back", v.tokens.length === 1 && v.tokens[0].bearer === rotated.variables[0].value);
    await mod.projectAccess({ id: neighbour.id, name: "voisin", scope: "team_a" });
    const all = await mod.removeProjectAccess(app);
    check("removing a site's keys leaves another site's alone", all.removed.length === 1 && v.tokens.length === 1 && v.tokens[0].projectId === neighbour.id);
    const signIn = fakeVercel({ teams: TEAMS, classic: false });
    const q = signIn.project({ name: "equipe", accountId: "team_a" });
    const refused = await rejects(direct(signIn).projectAccess({ id: q.id, name: "equipe", scope: "team_a" }));
    check("a key that may not make keys (a sign-in, a team's key) is refused, with the procedure", refused?.code === EXIT.NOT_CONFIGURED && /#organisation-key/.test(refused.procedure ?? "") && signIn.tokens.length === 0);
    // The sign-in of Vercel's command line is refused in its own words (measured on 28/09/2026):
    // read as a generic refusal, it told the person to sign in again, which cannot help.
    const cli = fakeVercel({ teams: TEAMS, login: true });
    const cq = cli.project({ name: "equipe", accountId: "team_a" });
    const cliRefused = await rejects(direct(cli).projectAccess({ id: cq.id, name: "equipe", scope: "team_a" }));
    check("... the sign-in of the host's command line too, in its own words, never 'sign in again'", cliRefused?.code === EXIT.NOT_CONFIGURED && /Full Account/.test(cliRefused?.message ?? "") && !/sign in again/.test(cliRefused?.message ?? "") && cli.tokens.length === 0, cliRefused?.message);
    // A key limited to a project is made in its team: asked without it, Vercel refuses (measured on
    // 28/09/2026), and a site in a personal space cannot have one, said in clear words.
    check("... a site's key is asked in the site's team", v.calls.filter((c) => c.method === "POST" && c.path === "/v3/user/tokens").every((c) => c.query.teamId === "team_a"), JSON.stringify(v.calls.filter((c) => c.path === "/v3/user/tokens")));
    const perso = fakeVercel({ northstar: false });
    const pp = perso.project({ name: "perso" });
    const persoRefused = await rejects(direct(perso).projectAccess({ id: pp.id, name: "perso", scope: null }));
    check("... and a site outside any team is refused in clear words, nothing made", persoRefused?.code === EXIT.NOT_CONFIGURED && /inside a team/.test(persoRefused?.message ?? "") && perso.tokens.length === 0, persoRefused?.message);
    const described = await direct(signIn).projectAccess({ id: q.id, name: "equipe", scope: "team_a" }, { inspect: true });
    check("... but its inspection gives the site's identifiers, for a key made by hand, and makes nothing", ids(described).HOST_SPACE === "team_a" && ids(described).HOST_SITE === q.id && signIn.tokens.length === 0);
    check("the module says where a key is made by hand, and the name it should carry", /^https:\/\//.test(mod.meta.keysPage ?? "") && mod.meta.siteKeyName?.({ id: q.id }) === `hvci-${q.id}`);
    const off = await direct(v).disconnectRepository(app);
    check("a site an earlier version linked to its repository is unlinked, and read back at the host (rule 1)", off.disconnected === true && off.wasLinked === true && p.link === null);
    const offAgain = await mod.disconnectRepository(app);
    check("... and unlinking a site that is not linked changes nothing", offAgain.disconnected === false && offAgain.wasLinked === false);
    check("the files of a project the CI deploys keep the host's own deployments off", JSON.parse(mod.runtime({ region: "fra1", pipeline: true }).files[0].content).git?.deploymentEnabled === false && !("git" in JSON.parse(mod.runtime({ region: "fra1" }).files[0].content)));
    if (existsSync(join(SCRIPTS, "host", "providers", "vercel", "ci", "host-ci.mjs"))) {
      const pipe = mod.pipeline();
      check("the module ships the CI's script under its neutral name, with the secrets it reads", pipe.files.length === 1 && pipe.files[0].path === "host-ci.mjs" && /export async function deploy/.test(pipe.files[0].content) && JSON.stringify(pipe.env) === JSON.stringify(["HOST_TOKEN", "HOST_SPACE", "HOST_SITE"]));
    } else {
      const none = await rejects(Promise.resolve().then(() => mod.pipeline()));
      check("a harness that does not provision an organisation's projects carries no CI script, and says so (6)", none?.code === EXIT.UNSUPPORTED && /#pipeline/.test(none.procedure ?? ""));
    }
  }

  // ── 13. The privacy registry, worded for the region recorded (rule 10) ────
  {
    const v = fakeVercel({ teams: TEAMS });
    const p = v.project({ name: "rgpd", accountId: "team_a" });
    const paris = await cli(v, ["subprocessor"], { dir: project(manifest([{ kind: "host-app", name: "rgpd", id: p.id, provider: "vercel", scope: "team_a", region: "cdg1" }])) });
    check("the entry names the region the manifest recorded", paris.code === 0 && /Paris - cdg1/.test(paris.out.entry?.purpose ?? "") && /en UE/.test(paris.out.entry?.transferMechanism ?? ""), paris.out.entry?.purpose);
    const us = await cli(v, ["subprocessor"], { dir: project(manifest([{ kind: "host-app", name: "rgpd", id: p.id, provider: "vercel", scope: "team_a", region: "iad1" }])) });
    check("... and says so when the site runs outside the EU", /hors de l'UE/.test(us.out.entry?.transferMechanism ?? ""));
    // Without a region in the manifest (a project born before the seam, or recorded by its folder's
    // link), the region is read at the host, never assumed: Frankfurt was written unread (final
    // review, 3.7).
    const there = v.project({ name: "rgpd-us", accountId: "team_a", region: "iad1" });
    const read = await cli(v, ["subprocessor"], { dir: project(manifest([{ kind: "host-app", name: "rgpd-us", id: there.id, provider: "vercel", scope: "team_a" }])) });
    check("without a region in the manifest, the one the host answers: outside the EU, said as read at the host, never Frankfurt assumed (3.7)", read.code === 0 && read.out.region === "iad1" && read.out.regionSource === "host" && /hors de l'UE/.test(read.out.entry?.transferMechanism ?? "") && !/Frankfurt/.test(JSON.stringify(read.out.entry ?? {})), JSON.stringify(read.out).slice(0, 300));
    const unset = v.project({ name: "rgpd-x", accountId: "team_a" });
    const none = await cli(v, ["subprocessor"], { dir: project(manifest([{ kind: "host-app", name: "rgpd-x", id: unset.id, provider: "vercel", scope: "team_a" }])) });
    check("... a region the host does not say either: not recorded, said, claiming neither the EU nor elsewhere", none.code === 0 && none.out.region === null && none.out.regionSource === null && /\(région non consignée\)/.test(none.out.entry?.purpose ?? "") && /non consignée/.test(none.out.entry?.transferMechanism ?? "") && !/en UE|hors de l'UE|Frankfurt/.test(none.out.entry?.transferMechanism ?? ""), JSON.stringify(none.out.entry ?? none.out).slice(0, 300));
    // A closed vault, met while the region is read at the host, stays an answer of its own: the entry
    // is never written as "not recorded" for a key that only waits to be unlocked (3.7). The module
    // here answers with the vault's own code (the Vercel module's requests say a key they could not
    // read as "no answer"); the project has what the registry's script needs, so a refusal missed
    // would write the entry.
    const lockedDir = project({ ...manifest([{ kind: "host-app", name: "rgpd-x", id: unset.id, provider: "vercel", scope: "team_a" }]), "package.json": { name: "rgpd-x", dependencies: { next: "15.0.0" } } });
    const closedVault = { ...vercel, findApp: async () => { throw Object.assign(new Error("the vault is locked"), { code: EXIT.LOCKED }); } };
    const locked = await host.runCli(["subprocessor", "--apply", "--project-dir", lockedDir], { module: closedVault, options: OPTS, fetchImpl: v.fetch, credential: () => TOKEN });
    check("... a closed vault met while the region is read: said as such (2), and nothing written", locked.code === EXIT.LOCKED && !existsSync(join(lockedDir, "src", "lib", "subprocessors.json")), JSON.stringify(locked));
    // record, for a site designated by its folder's link only: its region read at the host and written
    // in the manifest, as _track-resource promises (3.7).
    const linkedDir = project({ ".vercel/project.json": { projectId: there.id, orgId: "team_a", projectName: "rgpd-us" } });
    const recorded = await cli(v, ["record"], { dir: linkedDir });
    const manifestFile = join(linkedDir, ".hypervibe", "resources.json");
    const written = existsSync(manifestFile) ? (JSON.parse(readFileSync(manifestFile, "utf8")).resources ?? []).find((r) => r.kind === "host-app") : null;
    check("record, for a site its folder's link designates: its region read at the host, and written in the manifest (3.7)", recorded.code === 0 && recorded.out.region === "iad1" && (written?.region ?? written?.fields?.region) === "iad1", `${JSON.stringify(recorded.out).slice(0, 200)} | ${JSON.stringify(written)}`);
  }
  console.log("\n── The host's command line, for /start-hypervibe-code's installers (host.mjs tool, lot 8, 7a) ──");
  {
    const cliOf = vercel.requirements().clis[0];
    const asked = await host.runCli(["tool", "--os", "win32"], { module: vercel });
    check("the facade says the host's tool from its module, system by system, no key involved", asked.code === 0 && asked.out.name === cliOf.name && asked.out.label === cliOf.label && asked.out.installCommand === cliOf.installs.win32.command && asked.out.signInCommand === cliOf.signIn.command && asked.out.login === cliOf.login, JSON.stringify(asked.out));
    const one = await host.runCli(["tool", "--os", "darwin", "--field", "installCommand"], { module: vercel });
    check("... one value, as text, for a script of the shell", one.code === 0 && one.out === cliOf.installs.darwin.command, JSON.stringify(one.out));
    const none = await host.runCli(["tool", "--os", "win32"], { module: { meta: { provider: "nu", displayName: "Nu" }, requirements: () => ({ clis: [] }) } });
    check("... a host that names none answers code 6", none.code === 6, JSON.stringify(none));
    const bad = await host.runCli(["tool", "--os", "amiga"], { module: vercel });
    const field = await host.runCli(["tool", "--field", "secret"], { module: vercel });
    check("... an unknown system, an unknown field: refused", bad.code === 1 && field.code === 1);
    // Printed as the shell reads it: one value as text, never in JSON quotes (the macOS installer
    // runs what it reads). The machine's stack manifest out of reach: the default host answers.
    const raw = spawnSync(process.execPath, [join(HERE, "..", "scripts", "host", "host.mjs"), "tool", "--os", "darwin", "--field", "installCommand"], { cwd: WORK, encoding: "utf8", env: { ...process.env, HYPERVIBE_STACK_HOME: WORK } });
    check("... printed as text for the shell that reads it, never as JSON", raw.status === 0 && raw.stdout.trim() === cliOf.installs.darwin.command, `${raw.status} ${raw.stdout.slice(0, 120)} ${raw.stderr.slice(0, 200)}`);
  }

  // ── 14. A closed vault, met by a request to the host (final review, D1) ─────
  // The module read its key inside the try of its request: a closed vault (2) or no key (7) became
  // "no answer", retried four times, then "Vercel did not answer as expected" (1), and no skill
  // offered the vault's window.
  console.log("\n── A closed vault, met by a request to the host (D1) ──");
  {
    const v = fakeVercel({ token: TOKEN, teams: TEAMS });
    let asked = 0;
    const counting = (url, opts) => {
      asked += 1;
      return v.fetch(url, opts);
    };
    const shut = () => {
      throw Object.assign(new Error("the vault is locked"), { code: EXIT.LOCKED });
    };
    vercel.configure({ credential: shut, options: { ...OPTS, retryDelays: [0, 0, 0, 0] }, projectDir: WORK, fetchImpl: counting });
    const locked = await rejects(vercel.listApps());
    check("a closed vault met by a verb of the host is said as such (2), never \"no answer\" retried, and nothing is asked of the host (final review, D1)", locked?.code === EXIT.LOCKED && asked === 0, `${locked?.code} ${locked?.message} (${asked} requests)`);
    vercel.configure({ credential: () => "", options: { ...OPTS, retryDelays: [0, 0, 0, 0] }, projectDir: WORK, fetchImpl: counting });
    const none = await rejects(vercel.listApps());
    check("... and no key here: code 7 with its procedure, never \"Vercel did not answer\"", none?.code === EXIT.NOT_CONFIGURED && /#sign-in$/.test(none?.procedure ?? "") && asked === 0, `${none?.code} ${none?.message}`);
  }
  // ── host.mjs launched directly (Enterprise bench, 06/11/2026) ─────────────────────────────
  // through-forge.mjs imports host.mjs; a top-level await of runCli kept host.mjs from finishing its
  // evaluation, the import waited forever and Node exited with code 13, nothing written. Played as a
  // command, where the host is reached through the forge (a collaborator's machine): outside any
  // repository, it must answer, in JSON, never hang.
  {
    const text = readFileSync(join(SCRIPTS, "host", "host.mjs"), "utf8");
    check("host.mjs never awaits runCli at the top of the module (through-forge.mjs imports it)", !/^\s*const \{ code, out \} = await runCli\(/m.test(text));
    if (creds.REACHES_HOST === "forge") {
      const vide = join(WORK, "hors-depot");
      mkdirSync(vide, { recursive: true });
      const env = { ...process.env, HOME: vide, USERPROFILE: vide, HYPERVIBE_STACK_HOME: join(WORK, "home") };
      delete env.GH_TOKEN;
      delete env.GITHUB_TOKEN;
      const r = spawnSync(process.execPath, [join(SCRIPTS, "host", "host.mjs"), "status"], { cwd: vide, env, encoding: "utf8", timeout: 60000 });
      let json = null;
      try {
        json = JSON.parse(String(r.stdout ?? "").trim().split("\n").pop());
      } catch {
        json = null;
      }
      check("... and launched as a command through the forge, outside any repository, it answers in JSON (never code 13)", r.status !== 13 && json !== null, `code ${r.status} ${String(r.stderr ?? "").slice(0, 200)}`);
    }
  }
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks`);
process.exitCode = failures ? 1 : 0;
