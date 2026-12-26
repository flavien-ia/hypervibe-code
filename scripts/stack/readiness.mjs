#!/usr/bin/env node
// readiness.mjs - Is the stack of this machine ready? One command for the whole stack, whatever
// its providers (decision of the author, 19/11/2026: /start-hypervibe-code becomes an orchestrator of what is
// generic, and what is particular to a service lives with its module).
//
//   node readiness.mjs plan  [--project-dir <dir> | --no-project] [--stack <id>]
//       What to prepare BEFORE anything is asked: for each capability of the stack resolved here,
//       its module, the accounts and tools it needs, what it costs (dated, sourced) and the
//       "Before you start" section of its setup sheet (`#prepare`). Reads files only: no vault,
//       no network.
//   node readiness.mjs check [--project-dir <dir> | --no-project] [--stack <id>] [--for <capability,...>]
//       Capability by capability: `ready`, or the named list of what is missing, each with the
//       section of a sheet to follow (`procedure`). It asks each facade the questions /start-hypervibe-code has
//       always asked, and nothing here knows a provider. Every question is a READ (requirements,
//       status, a forge's git access, a database account's scope, the email services, a clock's
//       jobs, its watch, a dry run of what an earlier version left): nothing is created, changed
//       or written, at a provider or on the machine.
//
// What "ready" means: the capability's facade answers signed in, with every right its gestures
// need checked by a read that changes nothing (`missing` empty in its status). A right that could
// not be read is `untried`: said, never taken for granted. A capability is never ready on the
// presence of a key in the vault alone: a key filed for one service used to be said ready for
// another that it could not serve (first European run, review of 19/11/2026).
//
// `blocking`: what stops a first project (the forge, the site's host, the zone, the storage, the
// clock's key, the vault). The database's and the email service's keys are `deferrable`: /start-hypervibe-code
// offers them and goes on without. The clock's creation, its watch and a host's application on
// the forge are steps of their own sheets, said and never blocking.
//
// A key that several modules share is ONE key: `keys` groups what is missing by vault item, and
// says the one command that lists every right of that key at once (account-keys.mjs --item).
//
// --stack <id>: on a machine that carries several stacks, the one this command is about (the
// stack in view of resolve.mjs, HYPERVIBE_STACK_ID for this command and every facade it asks).
// A stack this machine does not carry, or an id that is none, stops the command before anything
// else is read: {error, stacks} (the stacks the machine carries), exit 7 or 1. The same for the
// stack the project of --project-dir names in its manifest. Without a stack named, on such a
// machine, a capability its stacks would not answer the same for is not resolved: `plan` lists
// it in `unresolved`, with the stacks to choose from.
//
// Running it again after a stop is the whole of "resuming": it reads where things stand and names
// the next step; nothing already done is asked twice.
//
// Exit: 0 ready (nothing blocking), 1 something blocking is missing, 2 or 3 the vault is closed
// (nothing else was asked), 1 with {error} on a usage error.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { accountKeys } from "./account-keys.mjs";
import { EXIT, sectionOf } from "./contract.mjs";
import { PRESETS } from "./preset.mjs";
import * as hostCredentials from "../host/credentials.mjs";
import { hasModule, moduleNames, openModule, sheetIn, sheetOf } from "./modules.mjs";
import { loadModule, namedStack, resolveProvider } from "./resolve.mjs";
import { forgeChoice } from "./forge-choice.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..");
const ROOT = join(SCRIPTS, "..");

/** The order things are asked in: the vault first (every key goes there), then what a first
 *  project cannot do without, then what can wait, the clock last (its alerts leave through the
 *  email service). */
export const ORDER = Object.freeze(["vault", "dns", "storage", "forge", "host", "db", "email", "ai", "clock"]);
/** A capability whose module asks its key at first use (meta.atFirstUse, said by its `status`): /start-hypervibe-code
 *  says nothing of it. The AI of the default stack is one (its key is asked by the skill that first
 *  needs a model); the European stack's lives on the account's key, and is checked here
 *  (22/11/2026, the European agent, lot B). Never blocking. */
const AT_FIRST_USE = "atFirstUse";
/** What a first project cannot do without. */
export const BLOCKING = Object.freeze(new Set(["vault", "dns", "storage", "forge", "host", "clock"]));
/** The capability-level sheets: what /start-hypervibe-code does for a capability, whatever its provider. */
export const START_SHEETS = Object.freeze({
  key: "scripts/stack/START.md#key",
  tools: "scripts/stack/START.md#tools",
  clock: "scripts/clock/START.md#clock",
  watch: "scripts/clock/START.md#watch",
  accountKeyEnd: "scripts/clock/START.md#account-key",
  dbKey: "scripts/db/START.md#key",
  dbScope: "scripts/db/START.md#scope",
  email: "scripts/email/START.md#choose",
  hostApp: "scripts/host/START.md#repository-app",
  forgeChoice: "scripts/stack/START.md#forge-choice",
});
/** What /start-hypervibe-code does for one capability, whatever its provider: its own sheet, when it has one. */
const startSheetOf = (capability) => (existsSync(join(SCRIPTS, capability, "START.md")) ? `scripts/${capability}/START.md` : null);
/** Where a key is made: the stack's sheet for a key with named lines or shared by several
 *  capabilities (one visit for all of them), the capability's own when it has one and is alone. */
const keyProcedure = (k, serves) => (serves.length === 1 && !k.rights.length && existsSync(join(SCRIPTS, serves[0], "START.md")) && sectionOf(readFileSync(join(SCRIPTS, serves[0], "START.md"), "utf8"), "key") ? `scripts/${serves[0]}/START.md#key` : START_SHEETS.key);

const rel = (file) => relative(ROOT, file).split(sep).join("/");
const entryOf = (v) => (v == null ? null : typeof v === "string" ? { provider: v } : v);

/** An organisation's sites that go online from the collaborators' computers (decisions of 30/11/2026):
 *  the host resolved here builds the site itself (meta.selfBuild), in a harness that is not a
 *  person's own (the host's credentials say no local sign-in: an administrator's or a
 *  collaborator's). The forge is then the organisation's choice, made at the administrator's
 *  /start-hypervibe-code: kept and checked like every capability (its key, its cost), with no runner on the way of
 *  a site (lot C2, 02/12/2026). A person's harness answers false here, and keeps its own rule (a host
 *  that builds the site itself takes the forge out of /start-hypervibe-code). Files only. */
export async function organisationBuildsFromComputers({ projectDir = null } = {}) {
  if (hostCredentials.LOCAL_SIGN_IN === true) return false;
  try {
    const loaded = await loadModule("host", { projectDir });
    return Boolean(loaded?.module?.meta?.selfBuild);
  } catch {
    return false;
  }
}
/** What is said of the forge on such a stack, in place of its runner. */
const withoutRunner = (setup) => ({
  note: "no runner is needed: the organisation's sites are built at their host and put online from the collaborators' computers, the forge only keeps and shares the code; count the instance alone, without the machine of a runner",
  procedure: setup ? `${setup}#without-runner` : null,
});

/** The preset the modules resolved here match, if one does (its id and label), else null. */
function presetOf(projectDir) {
  for (const [id, preset] of Object.entries(PRESETS)) {
    // A person's machine may hold what the stack gives a PERSON (preset.person: its optional forge,
    // 18/12/2026) in place of what it offers an organisation: either one is the stack.
    const same = Object.entries(preset.modules).every(([capability, wanted]) => {
      let has;
      try {
        has = resolveProvider(capability, { projectDir });
      } catch {
        return false;
      }
      return [wanted, preset.person?.[capability]].filter(Boolean).map(entryOf).some((want) => has?.provider === want.provider && (want.preset === undefined || has.options?.preset === want.preset));
    });
    if (same) return { id, label: preset.label, about: preset.about };
  }
  return null;
}

/** A module read without any key (its requirements and its meta): what `plan` says of it. */
async function describe(capability, { projectDir, provider = null }) {
  let loaded;
  if (provider) {
    if (!hasModule(capability, provider)) return null;
    loaded = { options: {}, source: "listed", ...(await openModule(capability, provider)) };
  } else {
    loaded = await loadModule(capability, { projectDir });
  }
  const mod = loaded.module;
  if (Array.isArray(mod.meta?.presets) && typeof mod.configure === "function") mod.configure({ credential: null, options: loaded.options, source: loaded.source });
  let needs = {};
  try {
    needs = typeof mod.requirements === "function" ? (await mod.requirements({})) ?? {} : {};
  } catch {
    needs = {};
  }
  const sheet = join(loaded.dir, "SETUP.md");
  const text = existsSync(sheet) ? readFileSync(sheet, "utf8") : "";
  const costs = mod.meta?.costs ?? null;
  return {
    capability,
    provider: loaded.provider,
    displayName: mod.meta?.displayName ?? loaded.provider,
    chosenBy: loaded.source,
    setup: sheetIn(loaded.dir),
    prepare: sectionOf(text, "prepare"),
    tools: (needs.clis ?? []).map((c) => c.name),
    keys: (needs.secrets ?? []).map((s) => s.item).filter(Boolean),
    ...(mod.meta?.build ? { build: mod.meta.build } : {}),
    // The host builds the site itself, started from this machine: only in a person's own harness.
    ...(capability === "host" && mod.meta?.selfBuild && hostCredentials.LOCAL_SIGN_IN === true ? { selfBuild: true } : {}),
    ...(costs ? { costs: { checked: costs.checked, source: costs.source, free: costs.free, billedWhen: costs.billedWhen } } : {}),
    ...(mod.meta?.[AT_FIRST_USE] === true ? { atFirstUse: true } : {}),
    ...(typeof mod.meta?.proposal?.only === "string" ? { only: mod.meta.proposal.only } : {}),
  };
}

/** What to prepare, for the stack resolved here. Files only. */
export async function plan({ projectDir = null } = {}) {
  const capabilities = [];
  const unresolved = [];
  for (const capability of ORDER) {
    try {
      const chosen = resolveProvider(capability, { projectDir });
      if (chosen.provider) {
        const d = await describe(capability, { projectDir });
        if (!d.atFirstUse) capabilities.push(d);
        continue;
      }
      // A capability that detects its provider (the email service): every module this harness
      // ships is a candidate, and the person chooses one when its turn comes.
      const candidates = [];
      for (const name of moduleNames(capability)) {
        const d = await describe(capability, { projectDir, provider: name });
        // A service offered only in a case of its own (`only`, 26/11/2026) is no candidate here.
        if (d && !d.only) candidates.push(d);
      }
      capabilities.push({ capability, provider: null, choice: "one of the candidates, chosen when its turn comes", candidates });
    } catch (e) {
      unresolved.push({ capability, reason: e?.message ?? String(e) });
    }
  }
  // A host that builds the site itself, in a PERSON's own harness (decision of 20/11/2026): nothing
  // of a forge is to prepare. Since 21/11/2026 (decision of the author) the forge leaves the
  // person's /start-hypervibe-code altogether on such a stack: no line, no key, no cost, no sentence. A forge the
  // person plugs in later is still used by /bootstrap; /start-hypervibe-code says nothing of it. An organisation's
  // administrator chooses the forge at the start of their harness (decision of 24/11/2026): there it stays (lot C2).
  // Since 18/12/2026 (decision of the author) the forge of such a stack may be OPTIONAL (the
  // European stack's, forge-choice.mjs): then it stays in the list, never blocking, as long as
  // the person has not declined it; its question is /start-hypervibe-code's step of its own (`choice`).
  if (capabilities.find((c) => c.capability === "host")?.selfBuild) {
    const at = capabilities.findIndex((c) => c.capability === "forge");
    const choice = forgeChoice({ projectDir });
    if (at >= 0 && (choice === null || choice === "none")) capabilities.splice(at, 1);
    else if (at >= 0) Object.assign(capabilities[at], { optional: true, choice, procedure: START_SHEETS.forgeChoice });
  } else if (await organisationBuildsFromComputers({ projectDir })) {
    // An organisation's stack whose sites go online from the collaborators' computers: the forge
    // the administrator chose stays, with its key and its cost, said without a runner.
    const forge = capabilities.find((c) => c.capability === "forge" && c.provider);
    if (forge) forge.withoutRunner = withoutRunner(forge.setup);
  }
  const composed = await accountKeys({ projectDir });
  return {
    stack: presetOf(projectDir),
    capabilities,
    // One line per account to open: the keys the modules share, each made once.
    // (A module that signs in through its own command line needs no key made: left out.)
    keys: composed.keys.filter((k) => capabilities.some((c) => (c.keys ?? []).includes(k.item) && !(c.tools ?? []).length)).map((k) => ({ item: k.item, service: k.service, serves: [...new Set(k.from.map((f) => f.capability).filter(Boolean))], rights: k.rights, prefilled: Boolean(k.prefilled) })),
    unresolved,
  };
}

// ── check ────────────────────────────────────────────────────────────────────

/** One facade's command, its JSON answer and its exit code. `text`: what it printed when that was
 *  not JSON (the vault's status is one word). */
function spawnFacade(script, args, { cwd }) {
  // Longer than the vault takes at most to say its tool does not answer (about 100 s): cut before,
  // a slow vault would read as a facade without an answer.
  const r = spawnSync(process.execPath, [join(SCRIPTS, script), ...args], { cwd, encoding: "utf8", timeout: 150000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  const text = String(r.stdout ?? "").trim();
  let out = null;
  try {
    out = text ? JSON.parse(text) : null;
  } catch {
    out = null;
  }
  return { code: r.status ?? (r.error ? EXIT.ERROR : 0), out, text, ...(r.error ? { failed: r.error.code === "ETIMEDOUT" ? "timeout" : String(r.error.message ?? r.error) } : {}) };
}

const closed = (code) => code === EXIT.LOCKED || code === EXIT.EXPIRED;
const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()) : []);

/** What a facade's `status` says, in the words of this command: the items that are missing. */
function fromStatus(capability, st, { keyItem }) {
  const items = [];
  const notes = [];
  const out = st.out ?? {};
  if (st.failed || (!st.out && st.code !== 0)) {
    return { state: "unknown", items: [{ what: st.failed === "timeout" ? "no answer in time" : (st.text || `the ${capability} facade ended with code ${st.code}`).slice(0, 300), procedure: null, kind: "unknown" }], notes };
  }
  // A status that ended in an error and says nothing of the key (a network down, a provider in
  // trouble) is not verified: never "refused", which would have a key that works made again.
  // Nor is a module of the person's own that cannot be used: it says why, and no key is in doubt.
  const ownModule = String(out.reason ?? "").startsWith("own-module-");
  if (st.code === EXIT.ERROR && out.error && (!out.reason || ownModule) && out.signedIn === undefined && out.connected === undefined) {
    return { state: "unknown", items: [{ what: `${ownModule ? "" : "not verified: "}${String(out.error).slice(0, ownModule ? 600 : 300)}`, procedure: out.procedure ?? null, kind: "unknown" }], notes };
  }
  // The clock says `connected`, the others `signedIn`: one meaning, "the key opens the account".
  const opens = out.signedIn === true || (out.signedIn === undefined && out.connected === true && !["refused", "rights", "no-key", "unreachable"].includes(out.reason));
  if (!opens) {
    const absent = ["not-configured", "no-key", "unmanaged"].includes(out.reason) || st.code === EXIT.NOT_CONFIGURED;
    if (out.reason === "unreachable") return { state: "unknown", items: [{ what: `not verified: ${out.detail ?? "the provider did not answer"}`, procedure: out.procedure ?? null, kind: "unknown" }], notes };
    // A key that opens the account and may not do this is completed, never made again.
    const rights = out.reason === "rights";
    items.push({
      what: out.detail ?? out.error ?? (typeof out.reason === "string" ? out.reason : "not connected on this machine"),
      procedure: out.procedure ?? null,
      kind: absent ? "absent" : rights ? "rights" : "refused",
      ...(rights && list(out.missing).length ? { rights: list(out.missing) } : {}),
      // The provider's own refusal of the key (401), said by a module that tells it from the rest.
      ...(out.keyRefused === true ? { keyRefused: true } : {}),
      ...(keyItem ? { key: keyItem } : {}),
    });
    return { state: "missing", items, notes };
  }
  const missing = list(out.missing);
  if (missing.length) {
    items.push({ what: `the key lacks: ${missing.join(", ")}`, rights: missing, procedure: out.rightsProcedure ?? out.procedure ?? null, kind: "rights", ...(keyItem ? { key: keyItem } : {}) });
  }
  const untried = list(out.untried);
  if (untried.length) notes.push(`not checked (${out.rightsNote ?? "nothing to try them on yet"}): ${untried.join(", ")}`);
  // A module that has another one do its work (the dns module `registrar`: a domain's zone stays at
  // its registrar) has nothing to sign in to, and says in a sentence when its key is asked.
  if (typeof out.delegates === "string" && typeof out.note === "string" && out.note.trim()) notes.push(out.note.trim());
  return { state: missing.length ? "missing" : "ready", items, notes, account: out.account ?? null };
}

/**
 * The stack's readiness.
 * @param {{projectDir?: string|null, only?: string[]|null,
 *   run?: (script: string, args: string[], o: {cwd: string}) => {code: number, out: object|null, text: string},
 *   keysOf?: Function}} [opts]  `run`, `keysOf`: recettes
 */
export async function check({ projectDir = null, only = null, run = spawnFacade, keysOf = accountKeys, fromComputers = null } = {}) {
  const machine = projectDir === null;
  // An organisation whose sites go online from the collaborators' computers (see
  // organisationBuildsFromComputers): the forge is checked like every capability, and no runner is
  // on the way of a site. `fromComputers`: recettes only.
  const organisationFromComputers = fromComputers ?? (await organisationBuildsFromComputers({ projectDir }));
  // No project: the machine's own stack, asked from a folder that is no project's.
  const cwd = machine ? HERE : projectDir;
  const ask = (script, args) => run(script, args, { cwd });
  const wanted = (c) => !only || only.includes(c);
  const out = { ready: false, vault: null, tools: [], keys: [], capabilities: [], next: null };

  // ── the vault: every key is read there, so nothing else is asked while it is closed ──
  const v = ask("vault/vault.mjs", ["status"]);
  const word = (v.out?.status ?? v.text ?? "").toString().trim().split(/\s+/)[0] || "unknown";
  const acct = ask("vault/vault.mjs", ["account"]);
  out.vault = { state: word, signedIn: acct.out?.signedIn === true };
  // The vault's tool did not answer in time: the vault is not closed, so nothing to open, and the
  // answer is neither 2 nor 3 (which send the caller to the unlock window).
  if (word === "unresponsive") {
    out.capabilities = ORDER.filter((c) => c !== "vault" && wanted(c)).map((capability) => ({ capability, state: "unknown", items: [], notes: ["not asked: the vault's tool did not answer in time"] }));
    out.next = { capability: "vault", what: "the vault's tool did not answer in time: the vault is not closed, do not open it again; the computer may be too busy, run this check again in a moment", procedure: null };
    return { code: EXIT.ERROR, out };
  }
  if (word !== "unlocked") {
    out.capabilities = ORDER.filter((c) => c !== "vault" && wanted(c)).map((capability) => ({ capability, state: "unknown", items: [], notes: ["not asked: the vault is closed"] }));
    out.next = { capability: "vault", what: out.vault.signedIn ? `the vault is ${word}: open it` : "no vault account is connected on this machine yet", procedure: null };
    return { code: word === "expired" ? EXIT.EXPIRED : EXIT.LOCKED, out };
  }

  // ── which key serves which capability (files only) ──
  const composed = await keysOf({ projectDir });
  const itemOf = (capability) => composed.keys.find((k) => k.from.some((f) => f.capability === capability && !f.alongside))?.item ?? null;

  // ── the tools the modules declare (installed, signed in), each check with its own delay ──
  const audit = ask("audit-clis.mjs", ["--json"]);
  out.tools = (audit.out?.results ?? []).map((r) => ({ tool: r.tool, status: r.status, ...(r.detail ? { detail: r.detail } : {}) }));
  const toolState = (name) => out.tools.find((t) => t.tool === name)?.status ?? null;

  let hostBuild = null;
  let hostSelfBuild = null;
  const byName = {};
  // The day an account's key ends, by vault item, when a capability's status says it.
  const keyEnds = new Map();
  // The host is asked before the forge (the answer keeps ORDER): a host that builds the site
  // itself, from this machine (its status says it in a person's own harness only), takes the forge
  // out of /start-hypervibe-code altogether (decision of the author, 21/11/2026), so the forge is then not asked
  // at all. An organisation's forge is always asked (organisationFromComputers, lot C2).
  const asked = ORDER.filter((c) => c !== "forge").flatMap((c) => (c === "host" ? ["host", "forge"] : [c]));
  for (const capability of asked) {
    if (capability === "vault" || !wanted(capability)) continue;
    // An OPTIONAL forge (18/12/2026): asked once, never blocking. Before the answer, one item, the
    // question, and nothing of the forge is read (no tool, no sign-in); declined, nothing at all.
    const optionalForge = capability === "forge" && hostSelfBuild && !organisationFromComputers ? forgeChoice({ projectDir: machine ? null : projectDir }) : null;
    if (capability === "forge" && hostSelfBuild && !organisationFromComputers && (optionalForge === null || optionalForge === "none")) continue;
    if (optionalForge === "ask") {
      // Its name, read in its module (files only, nothing asked of the forge), for the question to say it.
      const named = await loadModule("forge", { projectDir: machine ? null : projectDir }).then((m) => ({ provider: m.provider ?? null, displayName: m.module?.meta?.displayName ?? m.provider ?? null }), () => ({ provider: null, displayName: null }));
      const choiceEntry = { capability, provider: named.provider, displayName: named.displayName, setup: null, start: START_SHEETS.forgeChoice, state: "missing", blocking: false, optional: true, choice: "ask", items: [{ what: "whether the code also lives at the forge (optional: the site is built at its host whatever the answer)", procedure: START_SHEETS.forgeChoice, kind: "choice", blocking: false }], notes: [] };
      byName[capability] = choiceEntry;
      out.capabilities.push(choiceEntry);
      continue;
    }
    const facade = `${capability}/${capability}.mjs`;
    const scope = capability === "clock" && machine ? ["--machine"] : [];
    const entry = { capability, provider: null, displayName: null, setup: null, start: startSheetOf(capability), state: "unknown", blocking: BLOCKING.has(capability) && optionalForge !== "use", items: [], notes: [], ...(optionalForge === "use" ? { optional: true, choice: "use" } : {}) };
    byName[capability] = entry;
    out.capabilities.push(entry);

    if (capability === "email") {
      // The email service is detected: the one the stack names, else any service whose key answers.
      const providers = ask(facade, ["providers"]);
      const which = ask(facade, ["which"]);
      const named = which.out?.provider ?? null;
      // A service offered only in a case of its own (`proposal.only`: a project with a domain, on an
      // account the stack holds already, 26/11/2026) is never what connects the machine's email.
      const names = (providers.out?.providers ?? []).filter((p) => typeof p === "string" || !p?.proposal?.only).map((p) => (typeof p === "string" ? p : p.provider)).filter(Boolean);
      const answers = [];
      for (const name of named ? [named] : names) {
        const st = ask(facade, ["status", "--provider", name]);
        if (closed(st.code)) return { code: st.code, out: { ...out, vault: { ...out.vault, state: st.code === EXIT.EXPIRED ? "expired" : "locked" } } };
        answers.push({ name, st });
      }
      const ok = answers.filter((a) => a.st.out?.signedIn === true);
      entry.provider = named ?? ok[0]?.name ?? null;
      entry.displayName = ok[0]?.st.out?.displayName ?? answers[0]?.st.out?.displayName ?? null;
      entry.chosenBy = named ? which.out?.how ?? "the stack" : null;
      if (ok.length) entry.state = "ready";
      else {
        entry.state = "missing";
        entry.items.push({
          what: named ? `the key of the stack's email service is not filed, or it is refused (${answers[0]?.st.out?.reason ?? answers[0]?.st.out?.error ?? "no key"})` : "no email service is connected yet",
          procedure: START_SHEETS.email,
          kind: "absent",
          ...(named ? { provider: named } : { candidates: names, proposed: which.out?.proposed ?? null }),
        });
      }
      continue;
    }

    // What the module needs on the machine (its tools, its sheet). A facade that has no such verb
    // says its sheet in its status.
    const req = ask(facade, ["requirements", ...scope]);
    if (closed(req.code)) return { code: req.code, out: { ...out, vault: { ...out.vault, state: req.code === EXIT.EXPIRED ? "expired" : "locked" } } };
    const needs = req.code === 0 && req.out ? req.out : {};
    // A module whose key is asked at first use: nothing of it is said here, nothing else is asked.
    if (needs[AT_FIRST_USE] === true) {
      out.capabilities.splice(out.capabilities.indexOf(entry), 1);
      delete byName[capability];
      continue;
    }

    // Its tools first: a command line that is not installed, or not signed in, is what is missing.
    const tools = (needs.clis ?? []).map((c) => ({ name: c.name, signsIn: Boolean(c.login), status: toolState(c.name) }));
    for (const t of tools) {
      if (t.status && t.status !== "ready") entry.items.push({ what: `${t.name}: ${t.status === "missing" ? "not installed" : t.status === "logged-out" ? "installed, not signed in" : "not verified (no answer in time)"}`, procedure: START_SHEETS.tools, kind: "tool", tool: t.name });
    }

    const st = ask(facade, ["status", ...scope]);
    if (closed(st.code)) return { code: st.code, out: { ...out, vault: { ...out.vault, state: st.code === EXIT.EXPIRED ? "expired" : "locked" } } };
    // A key in the vault does the work of the command line's own sign-in (a machine where nobody can
    // open a browser): once the facade opens the account, that sign-in is not missing. A command line
    // that is not installed still is.
    if (st.out?.signedIn === true) {
      const signedOut = new Set(tools.filter((t) => t.status === "logged-out").map((t) => t.name));
      entry.items = entry.items.filter((i) => !(i.kind === "tool" && signedOut.has(i.tool)));
    }
    entry.provider = st.out?.provider ?? needs.provider ?? null;
    entry.displayName = st.out?.displayName ?? needs.displayName ?? null;
    entry.setup = needs.setup ?? st.out?.setup ?? (entry.provider ? sheetOf(capability, entry.provider) : null);
    if (capability === "host") {
      hostBuild = st.out?.build ?? null;
      // The host builds the site itself, started from this machine (its status says it only in the
      // person's own harness): no automation of the forge is on the way of a first project.
      hostSelfBuild = st.out?.selfBuild ?? null;
      if (hostSelfBuild) entry.selfBuild = hostSelfBuild;
    }
    // A module that signs in through its own command line is repaired there, never by a key.
    const read = fromStatus(capability, st, { keyItem: tools.some((t) => t.signsIn) ? null : itemOf(capability) });
    // A tool that is missing explains a facade that is not signed in: said once, by the tool.
    const toolMissing = entry.items.some((i) => i.kind === "tool");
    entry.items.push(...read.items.filter((i) => !(toolMissing && i.kind !== "rights")));
    entry.notes.push(...read.notes);
    entry.account = read.account ?? null;
    if (itemOf(capability) && Number.isFinite(Date.parse(String(st.out?.keyExpiresAt ?? "")))) keyEnds.set(itemOf(capability), st.out.keyExpiresAt);
    entry.state = entry.items.length ? (read.state === "unknown" && !toolMissing ? "unknown" : "missing") : read.state;

    // ── what a capability has beyond its key, each in its own sheet ──
    if (capability === "forge" && read.state === "ready") {
      const git = ask(facade, ["git-sign-in"]);
      if (["missing", "other"].includes(git.out?.state)) {
        entry.items.push({ what: git.out.state === "other" ? "git reaches the forge through something else than the harness's helper" : "git has no access of its own to the forge yet: a push would wait for ever", procedure: `${entry.setup}#git-sign-in`, kind: "setup" });
        entry.state = "missing";
      }
      // Can a repository's automation run now? Read where the forge says it (st.out.automations).
      entry.automations = st.out?.automations ?? null;
    }
    if (capability === "db" && read.state === "ready") {
      const sc = ask(facade, ["scope"]);
      if (["unique", "ambiguous"].includes(sc.out?.source)) entry.items.push({ what: sc.out.source === "ambiguous" ? "the account belongs to several organisations: which one holds the projects is to settle" : "the part of the account that holds the projects is to record", procedure: START_SHEETS.dbScope, kind: "setup", blocking: false });
    }
    if (capability === "clock" && read.state === "ready") {
      const s = st.out ?? {};
      entry.runsCode = s.runsCode ?? null;
      const inStep = s.state === "deployed" && s.upToDate === true && (s.runsCode === false || ["set", "borrowed"].includes(s.alert));
      if (!inStep) entry.items.push({ what: `the shared clock: ${s.state ?? "unknown"}${s.reason ? ` (${s.reason})` : ""}${s.state === "deployed" && s.alert === "missing" ? ", no alert channel yet" : ""}`, procedure: START_SHEETS.clock, kind: "setup", blocking: false });
      // A clock in place has three more things /start-hypervibe-code has always looked at, each a read: what an
      // earlier version left running beside it, its quota watch, and its own watch.
      if (s.state === "deployed") {
        const old = ask(facade, ["migrate", ...scope, "--dry-run"]);
        if (old.code === 0 && ((old.out?.migrated ?? []).length || old.out?.empty)) entry.items.push({ what: "background mechanisms of an earlier version still run beside the shared clock", procedure: START_SHEETS.clock, kind: "setup", blocking: false });
        if (s.runsCode !== false && s.upToDate === true) {
          const jobs = ask(facade, ["jobs", ...scope]);
          const watched = (jobs.out?.jobs ?? []).some((j) => (j.project ?? null) === null && j.module?.job === "usage");
          if (jobs.code === 0 && Array.isArray(jobs.out?.jobs) && !watched) entry.items.push({ what: "the quota watch is not registered on the clock yet", procedure: START_SHEETS.clock, kind: "setup", blocking: false });
          // An account's key that ends one day stops everything it serves: the clock tells the
          // person beforehand, at the date the key has today (a key made again has another one).
          for (const [item, ends] of jobs.code === 0 && Array.isArray(jobs.out?.jobs) ? keyEnds : []) {
            const project = `account-${item.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
            const told = jobs.out.jobs.some((j) => j.project === project && j.what === "account-key" && Date.parse(j.expiresAt) === Date.parse(ends));
            if (!told) entry.items.push({ what: `the key ${item} ends on ${new Date(Date.parse(ends)).toISOString().slice(0, 10)}, and the clock has no reminder of it`, procedure: START_SHEETS.accountKeyEnd, kind: "setup", blocking: false, item, project, keyExpiresAt: ends });
          }
        }
        const watch = ask(facade, ["watch-status", ...scope]);
        // The watch is part of the clock (decision of 05/12/2026): put in place in the clock's own
        // step, without a question of its own, the guardrail's being the person's yes as for the
        // clock and its quota watch.
        if (["absent", "other-clock"].includes(watch.out?.watch)) entry.items.push({ what: "nothing watches the clock yet: its watch is put in place with it", procedure: START_SHEETS.watch, kind: "setup", blocking: false });
        else if (watch.out?.watch === "set") entry.notes.push(...list(watch.out.problems).map((p) => `the clock's watch: ${p}`));
      }
    }
  }

  out.capabilities.sort((a, b) => ORDER.indexOf(a.capability) - ORDER.indexOf(b.capability));

  // ── a first deployment that goes through the repository's automation needs a forge that runs one ──
  // (A host that builds the site itself left the forge unasked above: nothing of it is said.)
  const forge = byName.forge;
  if (forge && organisationFromComputers) {
    // The organisation's sites go online from the collaborators' computers: the forge's key is
    // checked above like every other; no automation is on the way of a site, so its runner is
    // never blocking, and what it cannot say of itself is not asked.
    const w = withoutRunner(forge.setup);
    forge.withoutRunner = w;
    forge.notes.push(w.note);
  } else if (forge?.automations && hostBuild === "image") {
    const a = forge.automations;
    if (a.ready === false) {
      forge.items.push({ what: `no automation can run on the forge now (${a.reason ?? "no runner online"}): the site is deployed only through the repository's automation, so a first project would wait for ever`, procedure: a.procedure ?? null, kind: "automations" });
      forge.state = "missing";
    } else if (a.ready === null) forge.notes.push(`whether an automation can run on the forge could not be read (${a.reason ?? "unknown"}): the site is deployed only through one`);
    if (a.builds === "unverified") forge.notes.push("to confirm with whoever runs the forge, before the first project: its automations can build an image (Docker in the runner's jobs); nothing read here says it");
  } else if (forge?.automations?.ready === false) forge.notes.push(`no automation can run on the forge now (${forge.automations.reason ?? "no runner online"}): what a project schedules there, or its tests, would wait`);

  // ── the host's application on the forge, once both are connected (never blocking) ──
  if (byName.host?.state === "ready" && byName.forge?.state === "ready" && !hostSelfBuild) {
    const app = ask("host/host.mjs", ["repository-app"]);
    if (app.code === 0 && ["missing", "restricted"].includes(app.out?.state)) byName.host.items.push({ what: `the host's application on the forge is ${app.out.state === "missing" ? "not installed" : "limited to some repositories"}: a push would not deploy the site`, procedure: app.out.procedure ?? START_SHEETS.hostApp, kind: "setup", blocking: false, url: app.out.installUrl ?? app.out.configureUrl ?? null });
    else if (app.code === 0 && app.out?.state === "unknown") byName.host.notes.push(`the host's application on the forge could not be checked (${app.out.reason ?? "unknown"})`);
  }

  // ── one line per key: a key several modules share is made, or completed, ONCE ──
  for (const k of composed.keys) {
    const serves = [...new Set(k.from.map((f) => f.capability).filter(Boolean))].filter((c) => byName[c]);
    if (!serves.length) continue;
    const items = serves.flatMap((c) => byName[c].items.filter((i) => i.key === k.item));
    if (!items.length) continue;
    // Absent: made. Refused by its provider's own word: made again, where its module has a gesture
    // for it. A key one capability opens the account with, and another lacks a right for, works.
    const refused = !items.some((i) => i.kind === "absent") && items.some((i) => i.keyRefused);
    const works = !refused && items.some((i) => i.kind === "rights") && !items.some((i) => i.kind === "absent");
    const absent = !works && items.some((i) => i.kind === "absent" || i.kind === "refused");
    const lacking = [...new Set(items.flatMap((i) => i.rights ?? []))];
    out.keys.push({
      item: k.item,
      service: k.service,
      serves,
      state: refused && k.renew ? "to-renew" : absent ? "to-make" : "to-complete",
      // Every right of the key, whoever needs it: what the person ticks in ONE visit.
      rights: k.rights,
      missing: absent || !lacking.length ? k.rights : lacking,
      compose: `scripts/stack/account-keys.mjs ${machine ? "--no-project" : "--project-dir <dir>"} --item ${k.item}`,
      procedure: keyProcedure(k, serves),
    });
  }
  const whereOf = (i) => (i.key ? out.keys.find((k) => k.item === i.key)?.procedure ?? START_SHEETS.key : i.procedure);

  for (const c of out.capabilities) {
    for (const i of c.items) if (i.blocking === undefined) i.blocking = c.blocking && i.kind !== "unknown";
    c.deferrable = !c.blocking;
  }
  const first = out.capabilities.flatMap((c) => c.items.filter((i) => i.blocking).map((i) => ({ capability: c.capability, what: i.what, procedure: whereOf(i) })))[0] ?? null;
  out.next = first ?? out.capabilities.flatMap((c) => c.items.map((i) => ({ capability: c.capability, what: i.what, procedure: whereOf(i), optional: true })))[0] ?? null;
  out.ready = !first && !out.capabilities.some((c) => c.blocking && c.state === "unknown");
  return { code: out.ready ? EXIT.OK : EXIT.ERROR, out };
}

// ─── Launched as a script, or imported ────────────────────────────────────────
// Node gives a module its real path and keeps in argv[1] the path as it was typed. Compared as
// they come, the two differ as soon as the plugin is reached through a symbolic link (macOS's
// temporary folder, a ~/.claude kept by a configuration repository): the script then did
// nothing and exited 0, "I could not" read as "nothing to report" (3.3.9).
// Both are read to their real path. The same block in every script, held by
// tests/test-entry-point.mjs.
import { realpathSync as realPathOf } from "node:fs";
import { fileURLToPath as pathOfUrl } from "node:url";
function launchedDirectly() {
  try {
    if (!process.argv[1]) return false;
    const self = realPathOf(pathOfUrl(import.meta.url));
    const launched = realPathOf(process.argv[1]);
    return process.platform === "win32" ? self.toLowerCase() === launched.toLowerCase() : self === launched;
  } catch {
    return false;
  }
}

if (launchedDirectly()) {
  const args = process.argv.slice(2);
  const value = (flag) => {
    const at = args.indexOf(flag);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const cmd = args[0];
  const usage = "Usage: readiness.mjs plan|check [--project-dir <dir> | --no-project] [--stack <id>] [--for <capability,capability>]";
  const flags = args.slice(1);
  const bad = flags.filter((a, i) => (a.startsWith("--") ? !["--project-dir", "--no-project", "--stack", "--for"].includes(a) : !["--project-dir", "--stack", "--for"].includes(flags[i - 1])));
  if (!["plan", "check"].includes(cmd) || bad.length || (args.includes("--no-project") && args.includes("--project-dir")) || ["--project-dir", "--stack", "--for"].some((f) => args.includes(f) && !value(f)) || (value("--stack") ?? "").startsWith("--")) {
    process.stdout.write(`${JSON.stringify({ error: usage })}\n`);
    process.exit(EXIT.ERROR);
  }
  // --stack: the stack in view, on a machine that carries several (resolve.mjs). Set in this
  // process's environment before anything is resolved: every resolution here reads it, and every
  // facade `check` starts inherits it.
  if (value("--stack")) process.env.HYPERVIBE_STACK_ID = value("--stack");
  // Without a flag: the machine's own stack (what /start-hypervibe-code sets up), never the project of the
  // folder the command happens to run in.
  const projectDir = value("--project-dir") ?? null;
  try {
    // A stack named (by --stack, by the environment, or by the project's manifest) is checked
    // before anything else is read: one this machine does not carry stops the command here, with
    // the ones it carries. Nothing names one: nothing is read here.
    namedStack({ projectDir });
    if (cmd === "plan") {
      process.stdout.write(`${JSON.stringify(await plan({ projectDir }), null, 2)}\n`);
    } else {
      const only = value("--for") ? value("--for").split(",").map((c) => c.trim()).filter(Boolean) : null;
      const unknown = (only ?? []).filter((c) => !ORDER.includes(c));
      if (unknown.length) {
        process.stdout.write(`${JSON.stringify({ error: `Unknown capability: ${unknown.join(", ")} (known: ${ORDER.join(", ")}).` })}\n`);
        process.exit(EXIT.ERROR);
      }
      const r = await check({ projectDir, only });
      process.stdout.write(`${JSON.stringify(r.out, null, 2)}\n`);
      process.exitCode = r.code;
    }
  } catch (e) {
    process.stdout.write(`${JSON.stringify({ error: e?.message ?? String(e), ...(Array.isArray(e?.stacks) ? { stacks: e.stacks } : {}) })}\n`);
    process.exitCode = typeof e?.code === "number" ? e.code : EXIT.ERROR;
  }
}
