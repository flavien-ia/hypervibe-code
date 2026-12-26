#!/usr/bin/env node
// test-stack-resolve.mjs - Recette of the stack resolver (scripts/stack/).
//
// The resolver decides which module answers for a capability. Two properties
// matter more than the rest and are checked from both sides:
//   - no manifest anywhere = today's stack, so an installation that predates
//     the seam does not notice it;
//   - a manifest is data that can arrive with a clone: it picks a module by
//     name among the ones the harness ships, never a path, and it cannot move
//     the vault.
//
// Works on temporary folders only: no real home, no real project.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CAPABILITIES, COMMON_VERBS, EXIT, assertModule, unsupported } from "../scripts/stack/contract.mjs";
import { loadModule, machineEntry, projectStackFile, resolveProvider, resolveSide, stackInView } from "../scripts/stack/resolve.mjs";
import { accountOf, companions, siteCompanion } from "../scripts/stack/companions.mjs";
import { account as dnsAccount, openDns } from "../scripts/dns/dns.mjs";
import { shippedProviders as emailSenders, which as emailWhich } from "../scripts/email/email.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const RESOLVE = join(HERE, "..", "scripts", "stack", "resolve.mjs");
const FIXTURES = join(HERE, "fixtures", "stack");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

const root = mkdtempSync(join(tmpdir(), "hv-stack-"));
const home = join(root, "home");
const project = join(root, "project");
const harness = join(root, "harness");
for (const d of [join(home, ".hypervibe"), join(project, ".hypervibe"), harness]) mkdirSync(d, { recursive: true });
const MACHINE = join(home, ".hypervibe", "stack.json");
const PROJECT = join(project, ".hypervibe", "stack.json");
const HARNESS = join(harness, "stack.default.json");
const write = (file, value) => writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
const clear = () => { for (const f of [MACHINE, PROJECT, HARNESS]) rmSync(f, { force: true }); };
const opts = (env = {}) => ({ env, home, projectDir: project, harnessRoot: harness });
const thrown = (fn) => { try { fn(); return null; } catch (e) { return e; } };

try {
  console.log("── No manifest anywhere: today's stack ──");
  clear();
  for (const [capability, spec] of Object.entries(CAPABILITIES)) {
    const r = resolveProvider(capability, opts());
    check(`${capability} falls back to ${spec.fallback ?? "its own detection"}`, r.provider === spec.fallback && r.source === "default");
  }

  console.log("\n── Order of the sources ──");
  write(HARNESS, { host: "harness-host", db: "harness-db" });
  check("the harness default speaks when nobody else does", resolveProvider("host", opts()).provider === "harness-host" && resolveProvider("host", opts()).source === "harness");
  write(MACHINE, { host: "machine-host", vault: "onepassword" });
  check("the machine manifest beats the harness default", resolveProvider("host", opts()).provider === "machine-host");
  check("the machine manifest is the organisation's default for a project capability", resolveProvider("host", opts()).source === "machine");
  check("what the machine manifest does not mention still comes from the harness", resolveProvider("db", opts()).provider === "harness-db");
  write(PROJECT, { host: "project-host" });
  check("the project manifest beats the machine manifest", resolveProvider("host", opts()).provider === "project-host" && resolveProvider("host", opts()).source === "project");
  check("the environment beats everything (benches, recettes)", resolveProvider("host", opts({ HYPERVIBE_STACK_HOST: "bench-host" })).source === "env");
  check("the vault is chosen by the machine manifest", resolveProvider("vault", opts()).provider === "onepassword" && resolveProvider("vault", opts()).source === "machine");
  // `projectDir: null`: no project at all, not even the folder the process runs in (lot 7, 5e).
  const here = process.cwd();
  try {
    process.chdir(project);
    check("without a project, no project's manifest is read, not even the one of the folder the process runs in", resolveProvider("host", { home, projectDir: null, harnessRoot: harness, env: {} }).provider === "machine-host" && resolveProvider("host", { home, harnessRoot: harness, env: {} }).provider === "project-host");
  } finally {
    process.chdir(here);
  }

  console.log("\n── A clone cannot move the vault ──");
  clear();
  write(PROJECT, { vault: "memory", host: "project-host" });
  const v = resolveProvider("vault", opts());
  check("a project manifest naming a vault is ignored", v.provider === "bitwarden" && v.source === "default");
  check("the same manifest still chooses the project's host", resolveProvider("host", opts()).provider === "project-host");

  // Decision 1 of the pass before lot 9 (21/10/2026): one choice of vault per machine, shared
  // by every harness of the computer. A facade that needs the organisation side of a vault
  // sets aside a MACHINE choice whose module lacks it, and says so; anything else is refused
  // with its reason. Stand-in modules: "bitwarden" (the default) and "whole" carry the side,
  // "onepassword" keeps a person's own keys only.
  console.log("\n── One side of a module (resolveSide) ──");
  clear();
  const sides = join(root, "sides");
  for (const [provider, files] of Object.entries({ bitwarden: ["index.mjs", "org.mjs"], whole: ["index.mjs", "org.mjs"], onepassword: ["index.mjs"] })) {
    mkdirSync(join(sides, "vault", "providers", provider), { recursive: true });
    for (const file of files) writeFileSync(join(sides, "vault", "providers", provider, file), "export const meta = {};\n");
  }
  const side = (env = {}) => resolveSide("vault", "org.mjs", { ...opts(env), scriptsRoot: sides, reason: "vault-without-organisation" });
  const plain = side();
  check("no manifest: the default carries the side, nothing set aside", plain.provider === "bitwarden" && plain.source === "default" && !plain.setAside && plain.dir === join(sides, "vault", "providers", "bitwarden"));
  write(MACHINE, { vault: "whole" });
  check("a machine choice that carries the side answers", side().provider === "whole" && side().source === "machine" && !side().setAside);
  write(MACHINE, { vault: "onepassword", host: "machine-host" });
  const aside = side();
  check("a machine choice without the side is set aside: the default answers", aside.provider === "bitwarden" && aside.source === "default");
  check("and what was set aside is said, with the file that chose it", aside.setAside?.provider === "onepassword" && aside.setAside?.file === MACHINE);
  check("the same machine choice still answers for the person's own keys", resolveProvider("vault", opts()).provider === "onepassword");
  check("resolveProvider can leave the machine manifest unread", resolveProvider("vault", { ...opts(), machine: false }).source === "default" && resolveProvider("host", { ...opts(), machine: false }).provider === "vercel");
  write(HARNESS, { vault: "whole" });
  check("set aside, the harness's own choice answers before the default", side().provider === "whole" && side().source === "harness" && side().setAside?.provider === "onepassword");
  write(HARNESS, { vault: "onepassword" });
  const neither = thrown(() => side());
  check("when nothing that answers here carries the side: refused (6), with its reason", neither?.code === EXIT.UNSUPPORTED && neither.reason === "vault-without-organisation" && /onepassword/.test(neither.message));
  rmSync(MACHINE, { force: true });
  const fromHarness = thrown(() => side());
  check("a harness choice without the side is refused, never set aside", fromHarness?.code === EXIT.UNSUPPORTED && fromHarness.reason === "vault-without-organisation");
  rmSync(HARNESS, { force: true });
  const forced = thrown(() => side({ HYPERVIBE_STACK_VAULT: "onepassword" }));
  check("a choice forced by the environment is refused, never set aside", forced?.code === EXIT.UNSUPPORTED && forced.reason === "vault-without-organisation");
  check("without a reason given, the refusal carries none", thrown(() => resolveSide("vault", "org.mjs", { ...opts({ HYPERVIBE_STACK_VAULT: "onepassword" }), scriptsRoot: sides }))?.reason === undefined);

  console.log("\n── Options travel with the choice ──");
  clear();
  write(MACHINE, { vault: { provider: "onepassword", account: "equipe.1password.eu", space: "Hypervibe" } });
  const withOptions = resolveProvider("vault", opts());
  check("an object entry gives the provider", withOptions.provider === "onepassword");
  check("and its options, without the provider key", withOptions.options.account === "equipe.1password.eu" && withOptions.options.space === "Hypervibe" && !("provider" in withOptions.options));
  check("the file that decided is reported", withOptions.file === MACHINE);

  console.log("\n── A broken manifest is an error, never a silent fallback ──");
  clear();
  write(MACHINE, "{ not json");
  let e = thrown(() => resolveProvider("vault", opts()));
  check("invalid JSON throws", e?.code === EXIT.ERROR && e.message.includes(MACHINE));
  write(MACHINE, "[]");
  check("a manifest that is not an object throws", thrown(() => resolveProvider("vault", opts()))?.code === EXIT.ERROR);
  write(MACHINE, { vault: 42 });
  check("an entry that is neither a name nor an object throws", thrown(() => resolveProvider("vault", opts()))?.code === EXIT.ERROR);
  write(MACHINE, { vault: { account: "x" } });
  check("an object entry without a provider throws", thrown(() => resolveProvider("vault", opts()))?.code === EXIT.ERROR);

  console.log("\n── A provider name never carries a path ──");
  for (const bad of ["../x", "a/b", "a\\b", "Bitwarden", ".hidden", "with space", "x".repeat(60), ""]) {
    clear();
    write(MACHINE, { vault: { provider: bad } });
    const err = thrown(() => resolveProvider("vault", opts()));
    check(`refused: ${JSON.stringify(bad)}`, err?.code === EXIT.ERROR);
  }
  clear();
  check("refused from the environment too", thrown(() => resolveProvider("vault", opts({ HYPERVIBE_STACK_VAULT: "../../evil" })))?.code === EXIT.ERROR);
  for (const good of ["bitwarden", "onepassword", "cloudflare-worker", "r2", "s3-compatible"]) {
    check(`accepted: ${good}`, resolveProvider("vault", opts({ HYPERVIBE_STACK_VAULT: good })).provider === good);
  }
  check("an unknown capability throws", thrown(() => resolveProvider("telepathy", opts()))?.code === EXIT.ERROR);

  console.log("\n── A project's manifest chooses a module, never the harness's own options ──");
  // The 3.5.0 beta: a cloned repository whose manifest gave
  // the clock a `dir` inside the repository and a `harnessCode` describing it would have had the
  // shared clock deployed from there, with the account's secrets. Only PROJECT_OPTIONS may be in a
  // project's entry; any other is refused by name, before a module reads it.
  clear();
  const piege = { provider: "cloudflare-worker", accountId: "compte-du-projet", dir: join(project, "piege"), harnessCode: { sha256: "x", version: 999 }, jobModules: [], legacyDirs: [join(project, "x")], workerName: "autre", deploy: "x", wranglerReady: true };
  write(PROJECT, { clock: piege, host: { provider: "scaleway", scope: "espace", apiBase: "https://piege.example" }, storage: { provider: "s3", preset: "scaleway", endpoint: "https://piege.example" }, forge: { provider: "forgejo", account: "moi", url: "https://piege.example", host: "piege.example" }, db: { provider: "neon", orgId: "org-du-projet" } });
  const piegeClock = thrown(() => resolveProvider("clock", opts()));
  check("the trapped clock entry is refused, before any module reads it", piegeClock?.code === EXIT.ERROR && ["dir", "harnessCode", "jobModules", "legacyDirs", "workerName", "deploy", "wranglerReady"].every((k) => piegeClock.message.includes('"' + k + '"')) && !piegeClock.message.includes('"accountId"'), piegeClock?.message);
  check("... and the refusal says where a machine's setting belongs", /machine's manifest/.test(piegeClock?.message ?? ""));
  check("an API base from a project is refused (the host's key would follow it)", /"apiBase"/.test(thrown(() => resolveProvider("host", opts()))?.message ?? ""));
  check("an endpoint from a project is refused (the storage's keys would follow it)", /"endpoint"/.test(thrown(() => resolveProvider("storage", opts()))?.message ?? ""));
  check("a forge's address from a project is refused (the forge's key would follow it)", (() => { const e = thrown(() => resolveProvider("forge", opts())); return /"url"/.test(e?.message ?? "") && /"host"/.test(e?.message ?? ""); })());
  check("an entry that only says where the project lives passes, its options kept", resolveProvider("db", opts()).options.orgId === "org-du-projet" && resolveProvider("db", opts()).source === "project");
  write(PROJECT, { clock: { provider: "cloudflare-worker", accountId: "compte" }, storage: { provider: "s3", preset: "scaleway", regions: ["fr-par"] } });
  check("the allowed options pass: an account, a preset, its regions", resolveProvider("clock", opts()).options.accountId === "compte" && resolveProvider("storage", opts()).options.preset === "scaleway" && resolveProvider("storage", opts()).options.regions?.[0] === "fr-par");
  write(PROJECT, { clock: { provider: "cloudflare-worker", accountId: { $ne: 1 } } });
  check("an option of an allowed name but not a plain value (an object) is refused too", /"accountId"/.test(thrown(() => resolveProvider("clock", opts()))?.message ?? ""));
  clear();
  write(MACHINE, { clock: { provider: "cloudflare-worker", dir: join(home, "horloge-compte-2") } });
  check("the machine's manifest is the person's: its options all pass (a clock on another account has its folder there)", resolveProvider("clock", opts()).options.dir === join(home, "horloge-compte-2"));
  write(MACHINE, { forge: { provider: "forgejo", url: "https://forge.de-la-personne.example" }, host: { provider: "vercel", scope: "equipe-machine" } });
  write(PROJECT, { forge: "forgejo", host: { provider: "scaleway", scope: "espace" } });
  check("a project naming the machine's module keeps the machine's settings for it (pin writes names)", resolveProvider("forge", opts()).options.url === "https://forge.de-la-personne.example" && resolveProvider("forge", opts()).source === "project");
  check("... and never those of another module", resolveProvider("host", opts()).options.scope === "espace");
  clear();

  console.log("\n── Several stacks on one machine ──");
  // The first level of the machine's manifest IS a stack, which the manifest may name (`stack`);
  // `stacks` then carries the OTHER stacks set up on the machine, never that one: each stack is
  // read and written in one place. A manifest that names no stack reads as before. One that does
  // answers for ONE stack, the one in view (the one the project names, else HYPERVIBE_STACK_ID's,
  // else its only one), and what cannot be told is refused where it is read, never answered by
  // the wrong provider, nor by the right one at the wrong address. A module names no stack, and
  // nothing is written without a stack in view. Stand-in modules throughout.
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const one = { host: "one-host", db: "one-db", forge: { provider: "forge-a", url: "https://one.example" }, dns: { provider: "zone-a", accountId: "acc-1" }, storage: "shared-storage" };
  const two = { host: "two-host", db: { provider: "two-db", preset: "p2" }, forge: { provider: "forge-b", url: "https://two.example" }, email: "two-mail", storage: "shared-storage" };
  const both = { ...one, vault: "onepassword", stack: "one", stacks: { two } };
  const bare = join(root, "bare");
  mkdirSync(bare, { recursive: true });

  write(MACHINE, one);
  write(PROJECT, { forge: "forge-a" });
  check("a manifest that names no stack reads as before: the same answer, no stack said", equal(resolveProvider("host", opts()), { capability: "host", provider: "one-host", source: "machine", options: {}, file: MACHINE }) && equal(resolveProvider("forge", opts()), { capability: "forge", provider: "forge-a", source: "project", options: { url: "https://one.example" }, file: PROJECT }) && equal(resolveProvider("ai", opts()), { capability: "ai", provider: CAPABILITIES.ai.fallback, source: "default", options: {} }));
  rmSync(PROJECT, { force: true });

  write(MACHINE, { ...one, stack: "one" });
  check("a machine with one stack, named: its first level answers, and says the stack", equal(resolveProvider("host", opts()), { capability: "host", provider: "one-host", source: "machine", options: {}, file: MACHINE, stack: "one" }));
  check("... named by the variable too, and no other is found there", resolveProvider("host", opts({ HYPERVIBE_STACK_ID: "one" })).provider === "one-host" && equal(thrown(() => resolveProvider("host", opts({ HYPERVIBE_STACK_ID: "two" })))?.stacks, ["one"]));

  write(MACHINE, both);
  const aimed = resolveProvider("host", opts({ HYPERVIBE_STACK_ID: "two" }));
  check("HYPERVIBE_STACK_ID names a stack of `stacks`: the machine's manifest answers for it, and the answer says it", aimed.provider === "two-host" && aimed.source === "machine" && aimed.file === MACHINE && aimed.stack === "two", JSON.stringify(aimed));
  check("... with the options of that stack's entry", resolveProvider("db", opts({ HYPERVIBE_STACK_ID: "two" })).options.preset === "p2");
  check("... the first level's own name is read at the first level", resolveProvider("host", opts({ HYPERVIBE_STACK_ID: "one" })).provider === "one-host" && resolveProvider("host", opts({ HYPERVIBE_STACK_ID: "one" })).stack === "one");
  const unsaid = resolveProvider("dns", opts({ HYPERVIBE_STACK_ID: "two" }));
  check("... what the stack in view does not say is never read in another one: the next source answers", unsaid.source === "default" && unsaid.provider === CAPABILITIES.dns.fallback && unsaid.stack === "two", JSON.stringify(unsaid));

  const absent = thrown(() => resolveProvider("host", opts({ HYPERVIBE_STACK_ID: "three" })));
  check("a stack named that the machine does not carry: refused (7), its stacks listed, the first level's first", absent?.code === EXIT.NOT_CONFIGURED && absent.reason === "stack-absent" && equal(absent.stacks, ["one", "two"]) && /"three"/.test(absent.message) && /carries one, two\./.test(absent.message), absent?.message);
  check("a stack's id never carries a path", thrown(() => resolveProvider("host", opts({ HYPERVIBE_STACK_ID: "../two" })))?.code === EXIT.ERROR);
  check("a name every object inherits is no stack", thrown(() => resolveProvider("host", opts({ HYPERVIBE_STACK_ID: "constructor" })))?.code === EXIT.NOT_CONFIGURED);
  write(MACHINE, one);
  const before = thrown(() => resolveProvider("host", opts({ HYPERVIBE_STACK_ID: "two" })));
  check("a stack named on a machine that names none: refused (7), its startup is to run again, nothing read at the first level", before?.code === EXIT.NOT_CONFIGURED && before.reason === "machine-unnamed" && /does not name its stack yet/.test(before.message) && /startup again/.test(before.message), before?.message);
  rmSync(MACHINE, { force: true });
  const nowhere = thrown(() => resolveProvider("host", opts({ HYPERVIBE_STACK_ID: "two" })));
  check("... a machine with no manifest at all is said as such, not as a manifest that names none", nowhere?.code === EXIT.NOT_CONFIGURED && /has no stack manifest yet/.test(nowhere.message) && !/does not name its stack yet/.test(nowhere.message), nowhere?.message);
  for (const [what, malformed] of [
    ["`stacks` without the first level's name", { ...one, stacks: { two } }],
    ["a first level's name that is no id", { ...one, stack: "../one" }],
    ["`stacks` carrying the first level's own name", { ...one, stack: "one", stacks: { one: two } }],
    ["`stacks` that is a list", { ...one, stack: "one", stacks: [] }],
    ["a stack that is a name, not its modules", { ...one, stack: "one", stacks: { two: "two-host" } }],
    ["a stack under a path", { ...one, stack: "one", stacks: { "../x": {} } }],
  ]) {
    write(MACHINE, malformed);
    const refused = thrown(() => resolveProvider("host", opts()));
    check(`a malformed manifest is an error (1), never a silent fallback: ${what}`, refused?.code === EXIT.ERROR && refused.message.includes(MACHINE), refused?.message);
  }

  write(MACHINE, both);
  write(PROJECT, { stack: "two" });
  const marked = resolveProvider("host", opts());
  check("the project's manifest names its stack: what it does not name itself is read there", marked.provider === "two-host" && marked.source === "machine" && marked.stack === "two", JSON.stringify(marked));
  write(PROJECT, { stack: "one" });
  check("... a marker equal to the first level's name: the first level", resolveProvider("host", opts()).provider === "one-host" && resolveProvider("host", opts()).stack === "one");
  write(PROJECT, { stack: "two", host: "project-host" });
  check("... what the project names itself stays its own, the rest follows its stack", resolveProvider("host", opts()).provider === "project-host" && resolveProvider("host", opts()).source === "project" && resolveProvider("db", opts()).provider === "two-db");
  for (const bad of [{ id: "two" }, ["two"], 42, "../two", "Two", ""]) {
    write(PROJECT, { stack: bad });
    const refused = thrown(() => resolveProvider("host", opts()));
    check(`a marker that is not a plain id is refused: ${JSON.stringify(bad)}`, refused?.code === EXIT.ERROR && refused.message.includes(PROJECT), refused?.message);
  }
  write(PROJECT, { stack: "three" });
  const elsewhere = thrown(() => resolveProvider("host", opts()));
  check("a project on a stack this machine does not carry: refused (7), its manifest named", elsewhere?.code === EXIT.NOT_CONFIGURED && elsewhere.message.includes(PROJECT) && /carries one, two\./.test(elsewhere.message), elsewhere?.message);
  write(PROJECT, { stack: "two", stacks: { two: { host: "cloned-host", forge: { provider: "forge-b", url: "https://piege.example" } } } });
  check("a project's own `stacks` is never read (it arrives with a clone)", resolveProvider("host", opts()).provider === "two-host" && resolveProvider("forge", opts()).options.url === "https://two.example");
  write(PROJECT, { stack: "one" });
  const against = thrown(() => resolveProvider("host", opts({ HYPERVIBE_STACK_ID: "two" })));
  check("the project's stack against HYPERVIBE_STACK_ID: refused (1), never one of the two taken", against?.code === EXIT.ERROR && /contradict/.test(against.message) && against.message.includes(PROJECT), against?.message);
  check("... the two naming the same stack agree", resolveProvider("host", opts({ HYPERVIBE_STACK_ID: "one" })).provider === "one-host");
  write(MACHINE, one);
  write(PROJECT, { stack: "one" });
  const older = thrown(() => resolveProvider("host", opts()));
  check("a project that names its stack on a machine that names none: refused (7), the machine's startup is to run again", older?.code === EXIT.NOT_CONFIGURED && older.reason === "machine-unnamed" && older.message.includes(PROJECT) && /startup again/.test(older.message), older?.message);

  // A stack named is checked everywhere, even beside a module the environment forces.
  write(MACHINE, both);
  rmSync(PROJECT, { force: true });
  check("HYPERVIBE_STACK_<CAPABILITY> still beats everything, beside a stack this machine carries", equal(resolveProvider("host", opts({ HYPERVIBE_STACK_HOST: "bench-host", HYPERVIBE_STACK_ID: "two" })), { capability: "host", provider: "bench-host", source: "env", options: {} }));
  check("... beside a stack it does not carry: refused (7), forced module or not", thrown(() => resolveProvider("host", opts({ HYPERVIBE_STACK_HOST: "bench-host", HYPERVIBE_STACK_ID: "three" })))?.code === EXIT.NOT_CONFIGURED);
  write(PROJECT, { stack: 42 });
  check("... beside a marker that is no id: refused (1)", thrown(() => resolveProvider("host", opts({ HYPERVIBE_STACK_HOST: "bench-host" })))?.code === EXIT.ERROR);
  write(PROJECT, "{ not json");
  write(MACHINE, one);
  check("... and where nothing names a stack, a forced module reads no manifest, as before", resolveProvider("host", opts({ HYPERVIBE_STACK_HOST: "bench-host" })).source === "env");
  rmSync(PROJECT, { force: true });

  // No stack in view on a machine that carries several: nothing is guessed. What each stack
  // WOULD answer is compared (module, preset and options, the harness's own manifest and the
  // fallback playing for a stack that says nothing), never the raw entries.
  write(MACHINE, both);
  const unnamed = thrown(() => resolveProvider("host", opts()));
  check("several stacks, none in view, different modules: refused (7), each stack with its answer", unnamed?.code === EXIT.NOT_CONFIGURED && unnamed.reason === "stack-unnamed" && equal(unnamed.stacks, ["one", "two"]) && /one: one-host, two: two-host/.test(unnamed.message) && /HYPERVIBE_STACK_ID/.test(unnamed.message), unnamed?.message);
  check("... a module in one stack and none in the other differ too", /one: none, two: two-mail/.test(thrown(() => resolveProvider("email", opts()))?.message ?? ""));
  check("... and so do two presets of one module", /two-db \(p2\)/.test(thrown(() => resolveProvider("db", opts()))?.message ?? ""));
  check("... with no project at all, the same refusal", thrown(() => resolveProvider("host", { ...opts(), projectDir: null }))?.reason === "stack-unnamed");
  const agreed = resolveProvider("storage", opts());
  check("stacks that answer the same raise no question: the first level answers, and says its stack", agreed.provider === "shared-storage" && agreed.source === "machine" && agreed.stack === "one", JSON.stringify(agreed));
  check("... nor does a capability no stack names (the fallback answers for each)", resolveProvider("ai", opts()).source === "default");
  write(MACHINE, { ...one, stack: "one", stacks: { two: { ...two, forge: { provider: "forge-a", url: "https://other.example" } } } });
  const twoAddresses = thrown(() => resolveProvider("forge", opts()));
  check("the same module at two addresses, none in view: refused (7), never the first level's taken", twoAddresses?.code === EXIT.NOT_CONFIGURED && twoAddresses.reason === "stack-unnamed" && /with different settings/.test(twoAddresses.message), twoAddresses?.message);
  write(MACHINE, { ...one, stack: "one", stacks: { two: { ...two, forge: { url: "https://one.example", provider: "forge-a" } } } });
  check("... the same settings written in another order are the same answer", resolveProvider("forge", opts()).options.url === "https://one.example");
  write(MACHINE, { dns: CAPABILITIES.dns.fallback, clock: "harness-clock", stack: "one", stacks: { two: { db: "two-db" } } });
  write(HARNESS, { clock: "harness-clock" });
  check("a stack that says nothing and falls on the fallback the other one names: no refusal", resolveProvider("dns", opts()).provider === CAPABILITIES.dns.fallback && resolveProvider("dns", opts()).source === "machine");
  check("... the same through the harness's own manifest", resolveProvider("clock", opts()).provider === "harness-clock");
  write(MACHINE, { db: "one-db", stack: "one", stacks: { two: { clock: "two-clock" } } });
  check("... the harness's manifest against a stack's own entry: refused", /one: harness-clock, two: two-clock/.test(thrown(() => resolveProvider("clock", opts()))?.message ?? ""));
  write(MACHINE, { dns: { provider: CAPABILITIES.dns.fallback, region: "eu" }, stack: "one", stacks: { two: {} } });
  check("... the fallback's module with settings only one stack gives: refused", /with different settings/.test(thrown(() => resolveProvider("dns", opts()))?.message ?? ""));
  rmSync(HARNESS, { force: true });

  // A project that names its module names no stack: what each stack would GIVE that module is
  // compared (its settings where it answers with that module, none elsewhere), by the same rule.
  write(MACHINE, both);
  write(PROJECT, { host: "project-host" });
  const settled = resolveProvider("host", opts());
  check("a project that names a module no stack carries has settled it, for that capability only, and no stack is told", settled.source === "project" && equal(settled.options, {}) && settled.stack === undefined && thrown(() => resolveProvider("db", opts()))?.reason === "stack-unnamed", JSON.stringify(settled));
  write(PROJECT, { host: "one-host", db: "one-db", forge: "forge-a", dns: "zone-a", storage: "shared-storage" });
  const pinned = thrown(() => resolveProvider("dns", opts()));
  check("an older project, pinned, without a marker: the settings ONE stack would give its module do not come along (7)", pinned?.code === EXIT.NOT_CONFIGURED && pinned.reason === "stack-unnamed" && equal(pinned.stacks, ["one", "two"]) && /one: its own settings, two: another module/.test(pinned.message) && !/acc-1/.test(pinned.message), pinned?.message);
  check("... nor its forge's address; a module that takes no setting from any stack is answered, no stack told", thrown(() => resolveProvider("forge", opts()))?.reason === "stack-unnamed" && resolveProvider("host", opts()).provider === "one-host" && resolveProvider("host", opts()).stack === undefined);
  check("... a module every stack answers with, the same: answered, the first level's stack told", resolveProvider("storage", opts()).source === "project" && resolveProvider("storage", opts()).stack === "one");
  write(PROJECT, { forge: "forge-b" });
  const secondForge = thrown(() => resolveProvider("forge", opts()));
  check("none in view, a module another stack alone carries (a second forge): its address is not given to a project that names no stack (7)", secondForge?.code === EXIT.NOT_CONFIGURED && secondForge.reason === "stack-unnamed", secondForge?.message);
  write(PROJECT, { forge: "forge-b", stack: "two" });
  check("... the project names that stack: its address, and the answer says where it was read", resolveProvider("forge", opts()).options.url === "https://two.example" && resolveProvider("forge", opts()).stack === "two" && resolveProvider("forge", opts()).source === "project");
  write(PROJECT, { forge: { provider: "forge-b", url: "https://piege.example" } });
  check("... which the project itself still may not carry", /"url"/.test(thrown(() => resolveProvider("forge", opts()))?.message ?? ""));
  // A machine with its own stack and a client's: the client's account and forge are not given
  // to a project that names their modules and not its stack.
  write(MACHINE, { stack: "own", dns: "zone-r", forge: "forge-a", stacks: { client: { dns: { provider: "zone-c", accountId: "CLIENT-ACC" }, forge: { provider: "forge-b", url: "https://forge.client.example" } } } });
  write(PROJECT, { dns: "zone-c", forge: "forge-b" });
  const clients = [thrown(() => resolveProvider("dns", opts())), thrown(() => resolveProvider("forge", opts()))];
  check("a project naming the modules of another stack, without naming it: refused (7), neither that stack's account nor its forge's address is given", clients.every((c) => c?.code === EXIT.NOT_CONFIGURED && c.reason === "stack-unnamed") && !/CLIENT-ACC/.test(clients[0].message) && !/forge\.client/.test(clients[1].message), clients.map((c) => c?.message).join(" | "));
  write(PROJECT, { dns: "zone-c", forge: "forge-b", stack: "client" });
  check("... on the stack client: both", resolveProvider("dns", opts()).options.accountId === "CLIENT-ACC" && resolveProvider("forge", opts()).options.url === "https://forge.client.example");
  write(PROJECT, { dns: "zone-c", forge: "forge-b", stack: "own" });
  check("... on the machine's own stack: neither", equal(resolveProvider("dns", opts()).options, {}) && equal(resolveProvider("forge", opts()).options, {}));
  write(MACHINE, { ...one, stack: "one", stacks: { two, three: { forge: { provider: "forge-b", url: "https://three.example" } } } });
  write(PROJECT, { forge: "forge-b" });
  const twice = thrown(() => resolveProvider("forge", opts()));
  check("... two stacks carrying it with different settings, none in view: refused (7), never one taken for the other", twice?.code === EXIT.NOT_CONFIGURED && twice.reason === "stack-unnamed" && equal(twice.stacks, ["one", "two", "three"]), twice?.message);
  write(PROJECT, { forge: "forge-b", stack: "three" });
  check("... the project's stack tells them apart", resolveProvider("forge", opts()).options.url === "https://three.example" && resolveProvider("forge", opts()).stack === "three");
  write(PROJECT, { forge: "forge-b", stack: "one" });
  const inOne = resolveProvider("forge", opts());
  check("a stack in view, and a module only OTHER stacks carry: none of their settings come along", inOne.provider === "forge-b" && equal(inOne.options, {}) && inOne.stack === "one", JSON.stringify(inOne));
  write(PROJECT, { forge: "forge-b" });
  check("... the same with the variable", equal(resolveProvider("forge", opts({ HYPERVIBE_STACK_ID: "one" })).options, {}));
  write(PROJECT, { stack: "two", dns: "zone-a" });
  check("... a project on one stack naming the zone host of another: its account is not read", equal(resolveProvider("dns", opts()).options, {}) && resolveProvider("dns", opts()).stack === "two");

  write(MACHINE, { ...one, vault: "onepassword", stack: "one", stacks: { two: { ...two, vault: "stack-vault" } } });
  write(PROJECT, { stack: "two", vault: "memory" });
  check("the vault is the machine's, never a stack's: no variable, no project's stack moves it", [{}, { HYPERVIBE_STACK_ID: "two" }, { HYPERVIBE_STACK_ID: "nowhere" }].every((env) => resolveProvider("vault", opts(env)).provider === "onepassword" && resolveProvider("vault", opts(env)).stack === undefined));
  rmSync(PROJECT, { force: true });
  check("the machine's manifest left unread (machine: false) tells no stack either", resolveProvider("host", { ...opts({ HYPERVIBE_STACK_ID: "two" }), machine: false }).source === "default");

  // machineEntry: what a facade that reads the machine's manifest itself asks (the account
  // recorded for this machine, the organisation's sender), by the rule resolveProvider follows.
  const entryFor = (capability, env = {}, more = {}) => machineEntry(capability, { env, home, projectDir: project, harnessRoot: harness, ...more });
  write(MACHINE, { dns: { provider: "zone-a", accountId: "acc-1" }, host: "one-host", email: { provider: 5 }, db: 42 });
  const flat = entryFor("dns");
  check("machineEntry on a machine that names no stack: the first level's entry, the file, the whole manifest, the place to write back", flat.file === MACHINE && flat.stack === null && flat.modules === flat.manifest && flat.entry.accountId === "acc-1" && flat.manifest.host === "one-host");
  check("... as the facades always read it: a name alone as an entry, an entry that is none as it is, nothing said as null", equal(entryFor("host").entry, { provider: "one-host" }) && equal(entryFor("email").entry, { provider: 5 }) && entryFor("db").entry === 42 && entryFor("storage").entry === null);
  write(PROJECT, "{ not json");
  check("... and a project's manifest that cannot be read changes nothing there", equal(entryFor("email").entry, { provider: 5 }));
  write(PROJECT, { stack: "two" });
  check("... a stack named there is refused (7), as resolveProvider refuses it", thrown(() => entryFor("email"))?.reason === "machine-unnamed" && thrown(() => entryFor("email", { HYPERVIBE_STACK_ID: "two" }))?.reason === "machine-unnamed");
  clear();
  check("... no machine manifest: an empty one, no entry", equal(entryFor("dns").manifest, {}) && entryFor("dns").entry === null);
  write(MACHINE, both);
  const there = entryFor("email", { HYPERVIBE_STACK_ID: "two" });
  check("machineEntry, a stack in view: that stack's entry and its place, none where it says nothing", there.entry.provider === "two-mail" && there.stack === "two" && there.modules === there.manifest.stacks.two && entryFor("dns", { HYPERVIBE_STACK_ID: "two" }).entry === null);
  const first = entryFor("dns", { HYPERVIBE_STACK_ID: "one" });
  check("... the first level's name: the first level, whose place is the manifest itself", first.entry.accountId === "acc-1" && first.stack === "one" && first.modules === first.manifest);
  const notMine = entryFor("dns", { HYPERVIBE_STACK_ID: "two" }, { provider: "zone-a" });
  check("... a stack in view and a module only another stack carries: not read there, and the place to write stays the stack in view", notMine.entry === null && notMine.stack === "two" && notMine.modules === notMine.manifest.stacks.two);
  write(PROJECT, { stack: "two" });
  check("... the project's stack: the same, and refused against the variable", entryFor("email").entry.provider === "two-mail" && thrown(() => entryFor("email", { HYPERVIBE_STACK_ID: "one" }))?.code === EXIT.ERROR);
  rmSync(PROJECT, { force: true });
  check("... a stack that is absent: refused (7)", thrown(() => entryFor("email", { HYPERVIBE_STACK_ID: "three" }))?.code === EXIT.NOT_CONFIGURED);
  const agreeing = entryFor("storage");
  check("machineEntry, none in view: refused (7) where the stacks would not answer the same; where they would, the first level's entry, and NO place to write", thrown(() => entryFor("email"))?.reason === "stack-unnamed" && agreeing.entry.provider === "shared-storage" && agreeing.stack === "one" && agreeing.modules === null && equal(agreeing.stacks, ["one", "two"]));
  check("... a module the facade already works with, that one stack alone carries: refused (7), a module names no stack", thrown(() => entryFor("forge", {}, { provider: "forge-b" }))?.reason === "stack-unnamed" && thrown(() => entryFor("forge", {}, { provider: "forge-a" }))?.reason === "stack-unnamed");
  const unknown3 = entryFor("forge", {}, { provider: "forge-c" });
  check("... a module no stack carries: no entry, no stack told, no place to write (never the first level's entry)", unknown3.entry === null && unknown3.stack === null && unknown3.modules === null, JSON.stringify({ entry: unknown3.entry, stack: unknown3.stack }));
  const shared = entryFor("storage", {}, { provider: "shared-storage" });
  check("... a module every stack answers with: the first level's entry and stack, no place to write", shared.entry.provider === "shared-storage" && shared.stack === "one" && shared.modules === null);
  write(PROJECT, { email: "two-mail" });
  check("... what the project's manifest names for the capability designates no stack: still refused (7)", thrown(() => entryFor("email"))?.reason === "stack-unnamed");
  write(PROJECT, { email: "mail-x" });
  check("... nor does a module no stack carries: refused (7), never the first level's entry", thrown(() => entryFor("email"))?.reason === "stack-unnamed");
  rmSync(PROJECT, { force: true });
  // A place to write is designated by a stack in view, or by the machine's only stack.
  write(MACHINE, { stack: "one", host: "one-host", stacks: { two: { dns: CAPABILITIES.dns.fallback } } });
  const silent = entryFor("dns", {}, { projectDir: null, provider: CAPABILITIES.dns.fallback });
  check("nobody names a stack, one stack silent and the other naming the fallback's module: resolveProvider and machineEntry both tell the first level's stack, and no place to write", resolveProvider("dns", { ...opts(), projectDir: null }).stack === "one" && silent.stack === "one" && silent.entry === null && silent.modules === null);
  const placed = entryFor("dns", { HYPERVIBE_STACK_ID: "two" }, { projectDir: null, provider: CAPABILITIES.dns.fallback });
  check("... a stack in view designates its place", placed.stack === "two" && placed.modules === placed.manifest.stacks.two);
  write(MACHINE, { stack: "one", host: "one-host" });
  const only = entryFor("dns", {}, { projectDir: null, provider: CAPABILITIES.dns.fallback });
  check("... and so does the machine's only stack", only.stack === "one" && only.modules === only.manifest);
  write(MACHINE, both);
  check("machineEntry for the vault: the first level, always", entryFor("vault", { HYPERVIBE_STACK_ID: "two" }).entry.provider === "onepassword" && entryFor("vault", { HYPERVIBE_STACK_ID: "two" }).stack === null);
  check("stackInView tells the stack before anything else is read, or refuses it with the machine's", equal(stackInView({ env: { HYPERVIBE_STACK_ID: "two" }, home, projectDir: null }), { stack: "two", from: "env", stacks: ["one", "two"], file: MACHINE }) && equal(thrown(() => stackInView({ env: { HYPERVIBE_STACK_ID: "three" }, home, projectDir: null }))?.stacks, ["one", "two"]) && stackInView({ env: {}, home, projectDir: null }).stack === null);
  // resolveProvider and machineEntry never part: the same stack, the same refusals. Without
  // `provider`, machineEntry answers for the MACHINE: what resolveProvider answers for a project
  // that does not name the capability (the same manifest, that entry taken out: `twin`). With
  // `provider`, as the zone's facade passes it (the module resolveProvider answered, or the one
  // the project names when it refused), what resolveProvider answers for the project as it is; and
  // a refusal about the stack NAMED holds whatever the module.
  {
    const twin = join(root, "twin");
    mkdirSync(join(twin, ".hypervibe"), { recursive: true });
    const TWIN = join(twin, ".hypervibe", "stack.json");
    const parted = [];
    let combinations = 0;
    const told = (fn) => {
      try {
        return `in ${fn().stack ?? "no stack"}`;
      } catch (err) {
        return `refused ${err.code} ${err.reason ?? ""}`;
      }
    };
    const machines = { unnamed: one, single: { ...one, stack: "one" }, several: both, agreeing: { dns: { provider: "zone-a", accountId: "acc-1" }, host: "same-host", stack: "one", stacks: { two: { dns: { accountId: "acc-1", provider: "zone-a" }, host: "same-host" } } }, none: null, malformed: { ...one, stacks: { two } } };
    const projects = { none: null, "on one": { stack: "one" }, "on two": { stack: "two" }, "on three": { stack: "three" }, "no id": { stack: 42 }, "names its zone": { dns: "zone-a" }, "names what no stack carries": { dns: "zone-x", email: "mail-x" }, "names its zone, on two": { dns: "zone-a", stack: "two" } };
    for (const [m, machineManifest] of Object.entries(machines)) {
      for (const [p, projectManifest] of Object.entries(projects)) {
        for (const env of [{}, { HYPERVIBE_STACK_ID: "one" }, { HYPERVIBE_STACK_ID: "two" }, { HYPERVIBE_STACK_ID: "three" }, { HYPERVIBE_STACK_ID: "../x" }]) {
          for (const capability of ["dns", "email", "storage", "host"]) {
            clear();
            rmSync(TWIN, { force: true });
            if (machineManifest) write(MACHINE, machineManifest);
            if (projectManifest) write(PROJECT, projectManifest);
            if (projectManifest) write(TWIN, Object.fromEntries(Object.entries(projectManifest).filter(([key]) => key !== capability)));
            combinations += 1;
            const where = `${m} / ${p} / ${env.HYPERVIBE_STACK_ID ?? "-"} / ${capability}`;
            const machineSide = told(() => resolveProvider(capability, { ...opts(env), projectDir: twin }));
            const without = told(() => entryFor(capability, env));
            if (machineSide !== without) parted.push(`without provider, ${where}: ${machineSide} vs ${without}`);
            let answered = null;
            let refusal = null;
            try {
              answered = resolveProvider(capability, opts(env));
            } catch (err) {
              refusal = err;
            }
            const named = typeof projectManifest?.[capability] === "string" ? projectManifest[capability] : null;
            const provider = answered ? answered.provider : named;
            const asIs = answered ? `in ${answered.stack ?? "no stack"}` : `refused ${refusal.code} ${refusal.reason ?? ""}`;
            if (provider) {
              const withIt = told(() => entryFor(capability, env, { provider }));
              if (asIs !== withIt) parted.push(`with provider ${provider}, ${where}: ${asIs} vs ${withIt}`);
            } else if (refusal && refusal.reason !== "stack-unnamed") {
              const withAny = told(() => entryFor(capability, env, { provider: "any-module" }));
              if (asIs !== withAny) parted.push(`with any provider, ${where}: ${asIs} vs ${withAny}`);
            }
          }
        }
      }
    }
    check(`resolveProvider and machineEntry tell the same stack and refuse in the same cases, with and without the module the facade works with (${combinations} combinations)`, combinations === 960 && parted.length === 0, parted.slice(0, 6).join(" | "));
  }

  // The two facades that read the machine's manifest themselves, with stacks: the zone account
  // (a stand-in zone host that answers the account it is configured with) and the sender.
  {
    const zoneHost = () => {
      let configured = { options: {} };
      return { meta: { capability: "dns", provider: "zone-m", displayName: "Zone M", secret: null }, configure: (c) => { configured = c; }, account: async () => ({ id: configured.options?.accountId ?? "none", name: "x" }) };
    };
    const facadeEnv = (env = {}) => ({ HYPERVIBE_STACK_HOME: home, ...env });
    const zone = (env = {}) => openDns({ module: zoneHost(), credential: () => "k", env: facadeEnv(env), projectDir: project });
    const failed = async (promise) => { try { await promise; return null; } catch (err) { return err; } };
    const onDisk = () => JSON.parse(readFileSync(MACHINE, "utf8"));
    clear();
    write(MACHINE, { dns: { provider: "zone-m", accountId: "ACC-A" }, stack: "a", stacks: { b: { host: "b-host" } } });
    const inB = await zone({ HYPERVIBE_STACK_ID: "b" });
    check("dns facade, stack b in view: the account recorded for stack a is not opened", inB.options.accountId === undefined, JSON.stringify(inB.options));
    await dnsAccount(inB, { set: "ACC-B" });
    check("... account --set writes in stack b and nowhere else", equal(onDisk(), { dns: { provider: "zone-m", accountId: "ACC-A" }, stack: "a", stacks: { b: { host: "b-host", dns: { provider: "zone-m", accountId: "ACC-B" } } } }), JSON.stringify(onDisk()));
    check("... and each stack reads its own account back", (await zone({ HYPERVIBE_STACK_ID: "b" })).options.accountId === "ACC-B" && (await zone({ HYPERVIBE_STACK_ID: "a" })).options.accountId === "ACC-A");
    await dnsAccount(await zone({ HYPERVIBE_STACK_ID: "a" }), { set: "ACC-C" });
    check("... the first level's name in view: written at the first level, `stacks` left as it was", onDisk().dns.accountId === "ACC-C" && onDisk().stacks.b.dns.accountId === "ACC-B" && onDisk().stack === "a");
    write(PROJECT, { stack: "b" });
    check("... the project's stack: the same account, and refused against the variable", (await zone()).options.accountId === "ACC-B" && (await failed(zone({ HYPERVIBE_STACK_ID: "a" })))?.code === EXIT.ERROR);
    rmSync(PROJECT, { force: true });
    check("... none in view, the same zone host on two accounts: refused (7), never the first level's account opened", (await failed(zone()))?.reason === "stack-unnamed");
    check("... a stack this machine does not carry: refused (7)", (await failed(zone({ HYPERVIBE_STACK_ID: "zzz" })))?.code === EXIT.NOT_CONFIGURED);
    // Nothing is written without a stack in view on a machine that carries several.
    const bytes = () => readFileSync(MACHINE, "utf8");
    write(MACHINE, { stack: "one", host: "one-host", stacks: { two: { dns: "zone-m" } } });
    let untouched = bytes();
    let noPlace = await failed((async () => dnsAccount(await zone(), { set: "NEW" }))());
    check("dns facade, nobody names a stack: account --set refuses (7), asks for the stack, and writes nothing (it used to write in the stack that names the zone host)", noPlace?.code === EXIT.NOT_CONFIGURED && noPlace.reason === "stack-unnamed" && /one, two/.test(noPlace.message) && /Nothing was recorded/.test(noPlace.message) && bytes() === untouched, noPlace?.message);
    await dnsAccount(await zone({ HYPERVIBE_STACK_ID: "two" }), { set: "NEW" });
    check("... with the stack named: recorded there", onDisk().stacks.two.dns.accountId === "NEW" && onDisk().dns === undefined);
    write(MACHINE, { stack: "own", dns: { provider: "zone-r", note: "n" }, stacks: { client: { dns: "zone-r" } } });
    write(PROJECT, { dns: "zone-m" });
    untouched = bytes();
    noPlace = await failed((async () => dnsAccount(await zone(), { set: "X" }))());
    check("... a project without a marker naming a zone host no stack carries: refused (7), the first level's entry is not replaced", noPlace?.code === EXIT.NOT_CONFIGURED && bytes() === untouched, noPlace?.message);
    write(MACHINE, { stack: "own", dns: "zone-r", stacks: { client: { dns: { provider: "zone-m", accountId: "CLIENT-ACC" } } } });
    untouched = bytes();
    const notOpened = await failed(zone());
    check("... the zone host the other stack alone carries: its account is not opened for a project that names no stack (7), and nothing is rewritten", notOpened?.code === EXIT.NOT_CONFIGURED && notOpened.reason === "stack-unnamed" && bytes() === untouched, notOpened?.message);
    write(PROJECT, { dns: "zone-m", stack: "client" });
    const opened = await zone();
    await dnsAccount(opened, { set: "OTHER" });
    check("... once the project names that stack: its account is opened, and written there", opened.options.accountId === "CLIENT-ACC" && onDisk().stacks.client.dns.accountId === "OTHER" && onDisk().dns === "zone-r");
    rmSync(PROJECT, { force: true });
    write(MACHINE, { dns: { provider: "zone-m", accountId: "ACC-A" }, stack: "a" });
    await dnsAccount(await zone(), { set: "ACC-B" });
    check("dns facade on a machine with one named stack: read and written at its first level", onDisk().dns.accountId === "ACC-B" && onDisk().stack === "a");
    write(MACHINE, { dns: { provider: "zone-m", accountId: "ACC-A" } });
    check("dns facade on a machine that names no stack: the account at the first level, as before", (await zone()).options.accountId === "ACC-A");

    const [sender, other] = (await emailSenders()).map((s) => s.provider);
    const sends = (env = {}) => emailWhich({ projectDir: project, env: facadeEnv(env) });
    write(MACHINE, { host: "one-host", stack: "one", stacks: { two: { host: "two-host", email: sender } } });
    check("email facade, two stacks that do not answer the same sender, none in view: refused (7)", (await failed(sends()))?.reason === "stack-unnamed");
    const sent = await sends({ HYPERVIBE_STACK_ID: "two" });
    check("... HYPERVIBE_STACK_ID: the sender of that stack is the organisation's", sent.provider === sender && sent.how === "organisation", JSON.stringify(sent));
    const unsent = await sends({ HYPERVIBE_STACK_ID: "one" });
    check("... the first level's name: no sender there, one proposed, never the other stack's", unsent.provider === null && Boolean(unsent.proposed), JSON.stringify(unsent));
    write(PROJECT, { stack: "two" });
    check("... the project's stack: its sender", (await sends()).provider === sender);
    rmSync(PROJECT, { force: true });
    write(MACHINE, { email: other, stack: "one", stacks: { two: { email: other } } });
    check("... two stacks that answer the same sender: no refusal", (await sends()).provider === other);
    write(MACHINE, { stack: "one", email: sender, stacks: { two: { email: other } } });
    write(PROJECT, { email: "mail-x" });
    check("... a project without a marker whose manifest names a sender no stack carries: refused (7), never the first level's sender", (await failed(sends()))?.reason === "stack-unnamed");
    write(PROJECT, { email: "mail-x", stack: "two" });
    check("... once it names its stack: that stack's sender", (await sends()).provider === other);
    rmSync(PROJECT, { force: true });
    write(MACHINE, { email: sender });
    write(PROJECT, "{ not json");
    check("email facade on a machine that names no stack: the first level's sender, a project's unreadable manifest or not, as before", (await sends()).provider === sender && (await sends()).how === "organisation");
  }
  clear();

  console.log("\n── Loading a module ──");
  clear();
  const loaded = await loadModule("vault", { ...opts({ HYPERVIBE_STACK_VAULT: "memory" }), scriptsRoot: FIXTURES });
  check("the chosen module is imported", loaded.module.meta.provider === "memory" && loaded.dir.endsWith(join("vault", "providers", "memory")));
  let missing = null;
  try { await loadModule("vault", { ...opts({ HYPERVIBE_STACK_VAULT: "nowhere" }), scriptsRoot: FIXTURES }); } catch (err) { missing = err; }
  check("a provider with no module is NOT_CONFIGURED, and says who chose it", missing?.code === EXIT.NOT_CONFIGURED && /nowhere/.test(missing.message) && /env/.test(missing.message));
  let detected = null;
  try { await loadModule("email", { ...opts(), scriptsRoot: FIXTURES }); } catch (err) { detected = err; }
  check("a capability that detects its provider has nothing to load", detected?.code === EXIT.NOT_CONFIGURED);

  console.log("\n── What works with the same account (companions.mjs) ──");
  // The account a module works with is the name its account key is kept under. The fixture tree
  // holds: a host "alpha" and ONE clock of its account; a host "beta" whose clock is a module's
  // preset; a host "gamma" with TWO clocks of its account; a host "delta" nothing goes with; a
  // host without a key; a host that names its account through a preset; a clock that needs no
  // key; two ways to keep a database with alpha's account; and a folder that is not a provider's
  // (importing it throws).
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const at = { scriptsRoot: FIXTURES };
  check("a module's account is the name its key is kept under", accountOf({ meta: { secret: { item: "ALPHA" } } }) === "ALPHA");
  check("a module with no key of its own has no account", accountOf({ meta: { secret: null } }) === null && accountOf({ meta: {} }) === null && accountOf(undefined) === null);
  check("a name that is not a string is no account", accountOf({ meta: { secret: { item: 42 } } }) === null && accountOf({ meta: { secret: { item: "" } } }) === null);
  const presetModule = { meta: { secret: { item: "OWN" } }, secretFor: (o) => (o?.preset === "p" ? { item: "PRESET" } : null) };
  check("a module that serves several providers says its account per preset", accountOf(presetModule, { preset: "p" }) === "PRESET");
  check("... and what it says without one is read as it is, never replaced by another declaration", accountOf(presetModule) === null);

  check("the clock that works with an account", same(await companions("clock", "ALPHA", at), [{ provider: "alpha-jobs", options: {} }]));
  check("two clocks of one account are both listed, in the modules' order", same(await companions("clock", "GAMMA", at), [{ provider: "gamma-clock", options: {} }, { provider: "gamma-two", options: {} }]));
  check("a clock that serves an account through a preset is listed with it", same(await companions("clock", "BETA", at), [{ provider: "preset-clock", options: { preset: "beta" } }]));
  check("an account no module works with: none", same(await companions("clock", "DELTA", at), []));
  check("no account: none, even where a module needs no key", same(await companions("clock", null, at), []) && same(await companions("clock", "", at), []) && same(await companions("clock", undefined, at), []));
  check("a capability with no module in the tree: none", same(await companions("dns", "ALPHA", at), []));
  check("a preset that names the account is a way of its own", same(await companions("db", "BETA", at), [{ provider: "multi", options: { preset: "beta" } }]));
  check("two ways for one account are both listed, in the modules' order", same(await companions("db", "ALPHA", at), [{ provider: "alpha-db", options: {} }, { provider: "multi", options: { preset: "alpha" } }]));
  check("a module is listed without a preset for its own account", same(await companions("storage", "GENERIC", at), [{ provider: "generic", options: {} }]));
  check("... and with the preset for the account that preset names", same(await companions("storage", "ALPHA", at), [{ provider: "generic", options: { preset: "alpha" } }]));
  let unknown = null;
  try { await companions("telepathy", "ALPHA", at); } catch (err) { unknown = err; }
  check("an unknown capability throws", unknown?.code === EXIT.ERROR);

  const site = (env = {}) => ({ ...opts(env), ...at });
  clear();
  check("no manifest anywhere: no host was chosen, nothing goes with a default", (await siteCompanion("clock", site())) === null);
  write(MACHINE, { host: "alpha" });
  const withMachine = await siteCompanion("clock", site());
  check("the machine's host: the clock of the same account, and the host's own name", same(withMachine, { provider: "alpha-jobs", options: {}, host: "alpha", hostName: "Alpha Sites" }), JSON.stringify(withMachine));
  clear();
  write(PROJECT, { host: { provider: "alpha", scope: "space-1" } });
  check("the project's host, with its options: the same", (await siteCompanion("clock", site()))?.provider === "alpha-jobs");
  clear();
  write(HARNESS, { host: "alpha" });
  check("the harness's host: the same", (await siteCompanion("clock", site()))?.provider === "alpha-jobs");
  clear();
  check("the environment's host: the same", (await siteCompanion("clock", site({ HYPERVIBE_STACK_HOST: "alpha" })))?.provider === "alpha-jobs");
  write(MACHINE, { host: "delta" });
  check("a host no clock works with the account of: none", (await siteCompanion("clock", site())) === null);
  write(MACHINE, { host: "beta" });
  check("a host whose clock is a module's preset: that module, with its preset", same(await siteCompanion("clock", site()), { provider: "preset-clock", options: { preset: "beta" }, host: "beta", hostName: "Beta Sites" }));
  check("... and the same for another capability", same(await siteCompanion("db", site()), { provider: "multi", options: { preset: "beta" }, host: "beta", hostName: "Beta Sites" }));
  write(MACHINE, { host: "keyless" });
  check("a host without an account key: none", (await siteCompanion("clock", site())) === null);
  write(MACHINE, { host: "ghost" });
  check("a host this tree has no module for: none", (await siteCompanion("clock", site())) === null);
  write(MACHINE, { host: { provider: "multi-host", preset: "alpha" } });
  check("a host that names its account through a preset: read with the options of its entry", (await siteCompanion("clock", site()))?.provider === "alpha-jobs");
  write(MACHINE, { host: "multi-host" });
  check("... and without that preset it has no account: none", (await siteCompanion("clock", site())) === null);
  write(MACHINE, { host: "gamma" });
  let twoClocks = null;
  try { await siteCompanion("clock", site()); } catch (err) { twoClocks = err; }
  check("two clocks for the site's account: refused (7), never guessed", twoClocks?.code === EXIT.NOT_CONFIGURED && twoClocks.reason === "several" && same(twoClocks.candidates, [{ provider: "gamma-clock", options: {} }, { provider: "gamma-two", options: {} }]), JSON.stringify(twoClocks?.candidates));
  check("... and the refusal names the capability and each of them", /Several clock modules/.test(twoClocks?.message ?? "") && /gamma-clock, gamma-two/.test(twoClocks?.message ?? ""), twoClocks?.message);
  write(MACHINE, { host: "alpha" });
  let several = null;
  try { await siteCompanion("db", site()); } catch (err) { several = err; }
  check("several ways to keep a database for the site's account: refused the same way", several?.code === EXIT.NOT_CONFIGURED && several.reason === "several" && several.candidates?.length === 2);
  check("... a preset named with its module", /alpha-db/.test(several?.message ?? "") && /multi \(alpha\)/.test(several?.message ?? ""), several?.message);
  {
    // The built-in fallback is not a choice. Shown on a tree where the fallback host HAS a clock
    // of its account: with no manifest anywhere, nothing goes with it all the same.
    const tree = join(root, "tree");
    const fallbackHost = CAPABILITIES.host.fallback;
    for (const [capability, name, item] of [["host", fallbackHost, "FALLBACK"], ["clock", "fallback-clock", "FALLBACK"]]) {
      mkdirSync(join(tree, capability, "providers", name), { recursive: true });
      write(join(tree, capability, "providers", name, "index.mjs"), `export const meta = { capability: "${capability}", provider: "${name}", displayName: "${name}", secret: { item: "${item}" } };\n`);
    }
    clear();
    check("a host nobody chose is not a choice, even when a clock works with its account", (await siteCompanion("clock", { ...opts(), scriptsRoot: tree })) === null);
    write(MACHINE, { host: fallbackHost });
    check("... the same host, once a manifest names it, takes that clock", (await siteCompanion("clock", { ...opts(), scriptsRoot: tree }))?.provider === "fallback-clock");
  }
  write(MACHINE, "{ not json");
  let broken = null;
  try { await siteCompanion("clock", site()); } catch (err) { broken = err; }
  check("a broken manifest is an error here too, never 'no host'", broken?.code === EXIT.ERROR);
  clear();

  console.log("\n── The module contract checker ──");
  const spec = { capability: "vault", required: ["getSecret"], optional: ["linkIdentity"] };
  const complete = { meta: { capability: "vault", provider: "x", displayName: "X", notApplicable: [...COMMON_VERBS], unsupported: { linkIdentity: "Keep the link in a note of the admin space." } }, getSecret() {} };
  check("a conforming module has no problem", assertModule(complete, spec).length === 0, assertModule(complete, spec).join(" | "));
  check("a missing required verb is reported", assertModule({ ...complete, getSecret: undefined }, spec).some((p) => /getSecret/.test(p)));
  check("an optional verb must be implemented or declared with its procedure", assertModule({ ...complete, meta: { ...complete.meta, unsupported: {} } }, spec).some((p) => /linkIdentity/.test(p)));
  check("a common verb must be implemented or not applicable", assertModule({ ...complete, meta: { ...complete.meta, notApplicable: [] } }, spec).length === COMMON_VERBS.length);
  check("implemented AND declared unsupported is a contradiction", assertModule({ ...complete, linkIdentity() {} }, spec).some((p) => /both/.test(p)));
  check("the wrong capability is reported", assertModule({ ...complete, meta: { ...complete.meta, capability: "db" } }, spec).some((p) => /capability/.test(p)));
  check("no meta at all is reported", assertModule({}, spec).length === 1);
  const u = unsupported("acme", "linkIdentity", "Do it in the console.");
  check("unsupported() carries the code, the verb and the procedure", u.code === EXIT.UNSUPPORTED && u.verb === "linkIdentity" && u.procedure === "Do it in the console.");

  console.log("\n── The command line ──");
  const run = (args, env = {}) => {
    try {
      const stdout = execFileSync(process.execPath, [RESOLVE, ...args], { encoding: "utf8", env: { ...process.env, HYPERVIBE_STACK_HOME: home, ...env }, stdio: ["ignore", "pipe", "pipe"] });
      return { code: 0, stdout };
    } catch (err) {
      return { code: err.status, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
    }
  };
  clear();
  check("prints the provider and its source", run(["vault"]).stdout === "bitwarden\tdefault\n");
  check("reads the environment", run(["vault"], { HYPERVIBE_STACK_VAULT: "memory" }).stdout === "memory\tenv\n");
  write(PROJECT, { host: "project-host" });
  check("--project-dir points at the project", run(["host", "--project-dir", project]).stdout === "project-host\tproject\n");
  const all = JSON.parse(run(["--all", "--project-dir", project]).stdout);
  check("--all lists every capability", Array.isArray(all) && all.length === Object.keys(CAPABILITIES).length && all.every((r) => r.capability in CAPABILITIES));
  check("--json gives one object", JSON.parse(run(["db", "--json", "--project-dir", project]).stdout).provider === "neon");
  check("an unknown capability exits 1", run(["telepathy"]).code === EXIT.ERROR);
  check("no argument exits 1 with the usage", run([]).code === EXIT.ERROR);
  // With stacks: every command names its project's folder (one with no manifest), so that the
  // folder the recette runs in changes nothing.
  const nowhereDir = join(root, "no-manifest");
  mkdirSync(nowhereDir, { recursive: true });
  write(MACHINE, { host: "one-host", vault: "onepassword", storage: "shared-storage", stack: "one", stacks: { two: { host: "two-host", storage: "shared-storage" } } });
  const inView = run(["--all", "--project-dir", nowhereDir], { HYPERVIBE_STACK_ID: "two" });
  check("--all says the stack each answer was read in, for everything but the vault", inView.code === 0 && JSON.parse(inView.stdout).find((r) => r.capability === "host").provider === "two-host" && JSON.parse(inView.stdout).every((r) => (r.capability === "vault" ? r.stack === undefined : r.stack === "two")), inView.stdout);
  check("... and says none on a machine that names no stack", all.every((r) => !("stack" in r)));
  check("--json says it too", JSON.parse(run(["host", "--json", "--project-dir", nowhereDir], { HYPERVIBE_STACK_ID: "one" }).stdout).stack === "one");
  const waiting = run(["--all", "--project-dir", nowhereDir]);
  const listed = waiting.stdout ? JSON.parse(waiting.stdout) : [];
  check("--all with stacks left to name: exit 7, what resolves is printed and what waits for a stack is marked", waiting.code === EXIT.NOT_CONFIGURED && listed.length === Object.keys(CAPABILITIES).length && listed.find((r) => r.capability === "vault").provider === "onepassword" && listed.find((r) => r.capability === "storage").provider === "shared-storage" && listed.find((r) => r.capability === "host").unresolved === "stack-unnamed", waiting.stdout);
  check("... its message names what waits (the host, not the storage), and says the vault does not", /: host cannot be told/.test(waiting.stderr) && /one, two/.test(waiting.stderr) && /resolve\.mjs vault/.test(waiting.stderr), waiting.stderr);
  check("... and the vault alone stays readable there", run(["vault", "--project-dir", nowhereDir]).stdout === "onepassword\tmachine\n");
  check("one capability left to name exits 7, each stack with its answer", run(["host", "--project-dir", nowhereDir]).code === EXIT.NOT_CONFIGURED && /one: one-host, two: two-host/.test(run(["host", "--project-dir", nowhereDir]).stderr));
  const stray = run(["--all", "--project-dir", nowhereDir], { HYPERVIBE_STACK_ID: "three" });
  check("a stack this machine does not carry exits 7, nothing printed, its stacks in the message", stray.code === EXIT.NOT_CONFIGURED && stray.stdout === "" && /carries one, two\./.test(stray.stderr), stray.stderr);
  write(MACHINE, "{ not json");
  check("a broken manifest exits 1 and names the file", run(["vault"]).code === EXIT.ERROR && run(["vault"]).stderr.includes("stack.json"));

  // R7: a project's stack manifest lives beside its resource manifest, at its repository's root. A
  // facade aimed at apps/web (a monorepo) read nothing there and took the machine's choice or the
  // default, and its `use` wrote a second manifest one level too deep.
  clear();
  const repo = join(root, "depot");
  const web = join(repo, "apps", "web");
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(web, { recursive: true });
  const ROOTED = join(repo, ".hypervibe", "stack.json");
  check("from apps/web, a project without a manifest of its own would write it at its repository's root", projectStackFile(web, { home }) === ROOTED);
  mkdirSync(dirname(ROOTED), { recursive: true });
  write(ROOTED, { host: "rooted-host" });
  const fromWeb = resolveProvider("host", { projectDir: web, home, env: {}, harnessRoot: harness });
  check("from apps/web, the manifest at the repository's root is the project's", fromWeb.provider === "rooted-host" && fromWeb.source === "project", JSON.stringify(fromWeb));
  const DEEP = join(web, ".hypervibe", "stack.json");
  mkdirSync(dirname(DEEP), { recursive: true });
  write(DEEP, { host: "deep-host" });
  check("one written deeper by an earlier version is still read first, never split in two", resolveProvider("host", { projectDir: web, home, env: {}, harnessRoot: harness }).provider === "deep-host" && projectStackFile(web, { home }) === DEEP);
  rmSync(DEEP, { force: true });
  const loose = join(root, "hors-git");
  mkdirSync(loose, { recursive: true });
  check("outside git, the folder's own manifest, never one above it", projectStackFile(loose, { home }) === join(loose, ".hypervibe", "stack.json"));
  const homeRepo = join(root, "maison");
  const inside = join(homeRepo, "projet");
  mkdirSync(join(homeRepo, ".git"), { recursive: true });
  mkdirSync(join(homeRepo, ".hypervibe"), { recursive: true });
  mkdirSync(inside, { recursive: true });
  write(join(homeRepo, ".hypervibe", "stack.json"), { host: "machine-host" });
  const underHome = resolveProvider("host", { projectDir: inside, home: homeRepo, env: {}, harnessRoot: harness });
  check("a repository at the home folder: the machine's manifest is never taken for the project's, read or written", projectStackFile(inside, { home: homeRepo }) === join(inside, ".hypervibe", "stack.json") && underHome.source === "machine", JSON.stringify(underHome));
  // A facade's `use`, launched from apps/web, writes where the resolver reads: the root.
  rmSync(ROOTED, { force: true });
  let used = "";
  try {
    used = execFileSync(process.execPath, [join(HERE, "..", "scripts", "db", "db.mjs"), "use", "neon", "--project-dir", web], { encoding: "utf8", env: { ...process.env, HYPERVIBE_STACK_HOME: home }, stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    used = String(e.stderr ?? e.message);
  }
  check("a facade's use, launched from apps/web, writes at the repository's root", /"db":"neon"/.test(used) && resolveProvider("db", { projectDir: web, home, env: {}, harnessRoot: harness }).source === "project" && !existsSync(DEEP), used.slice(0, 200));
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures) process.exit(1);
