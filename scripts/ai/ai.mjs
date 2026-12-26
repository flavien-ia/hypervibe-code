#!/usr/bin/env node
// ai.mjs - The AI facade: a project's language models, whichever provider serves them.
//
// Two planes (scripts/ai/contract.mjs). The CALLS plane is the project's own brick (src/server/ai.ts
// and the agents' ai.ts), which speaks the OpenAI format to the address this facade hands out. The
// MANAGEMENT plane is the AI module chosen for the project (scripts/stack/resolve.mjs, capability
// "ai"), configured here with the credential it declares, read where this harness keeps it
// (credentials.mjs).
//
// Skills and scripts never name a provider: they call this file.
//
//   node ai.mjs providers                                    the AI modules this harness ships
//   node ai.mjs which        [--project-dir <d>]             the provider of this project, and what it promises
//   node ai.mjs requirements | status | quotas | rules [--project-dir <d>]
//   node ai.mjs models   [--kind chat|embedding] [--tier free|eco|quality] [--limit <n>] [--project-dir <d>]
//   node ai.mjs estimate --profile <chat|traitement|generation|qr> --per-day <n> --tier <eco|quality|free> [--project-dir <d>]
//   node ai.mjs endpoint [--project <name>] [--only <a,b>] [--project-dir <d>]
//                             the address, the request's extra fields, the key's variable: what the brick is written with
//   node ai.mjs prices   --models <a,b> [--project-dir <d>]  the prices the brick computes its costs from, dated
//   node ai.mjs brick    --out <file> [--app <name>] [--models <a,b>] [--only <a,b>] [--force]
//                        [--base-url <url>]
//                             the project's brick written from its template with what the provider says
//                             (its address, its request fields, the key's variable, the prices); never over
//                             an existing file without --force. --base-url: the provider's address as an
//                             organisation's administrator handed it down with the project's key, for a
//                             harness that holds no account key to ask the provider (30/11/2026)
//   node ai.mjs create-key --name <n> --cap <amount> [--daily] [--holder site|<process>] [--project <name>]
//                          [--models <a,b>] [--project-dir <d>] [--record-in <repository root>]
//                             a capped key, written by the module into <d> (and, for the site, its host);
//                             never printed. --record-in: recorded in that repository's manifest (kind ai-key)
//   node ai.mjs keys     [--project <name>]                  identifiers only
//   node ai.mjs revoke   --id <id> [--provider <p>]          the key stops at once (asks, in the guardrail)
//   node ai.mjs inventory [--project-dir <d>]                the project's keys, from its manifest
//   node ai.mjs remove   --confirm <project> [--project-dir <d>] [--dry-run]
//                             every key of the manifest revoked, each at its own provider
//   node ai.mjs subprocessor [--apply] [--project-dir <d>]   the provider's privacy entry; --apply writes it
//
// Every command prints ONE JSON object on stdout. Exit codes: scripts/stack/contract.mjs (0 ok,
// 1 error, 2 the vault: locked, or the key absent or unreadable, said by `reason`, 3 expired,
// 4 absent, 6 not supported here, with its `procedure`, 7 a gesture this harness does not make).

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, ProviderError } from "../stack/contract.mjs";
import { everyModule, openModule, sheetOf } from "../stack/modules.mjs";
import { loadModule } from "../stack/resolve.mjs";
import { settledFor } from "../stack/settled.mjs";
import { HOLDER_SITE, MANIFEST_KIND } from "./contract.mjs";
import { managementCredential } from "./credentials.mjs";
import { applyEntry } from "../privacy/apply-entry.mjs";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..");
const MANIFEST = join(SCRIPTS, "manifest", "manifest.mjs");

/** No key of any provider ever leaves in what this facade prints, whatever an answer carried. */
const MASKS = [/\bsk-[A-Za-z0-9_-]{16,}/g];
const mask = (text) => MASKS.reduce((t, m) => t.replace(m, "<masked>"), text);

/** The AI of one project: its module, configured. `module`, `options`, `credential`, `fetchImpl`:
 *  recettes only, in-process. `provider`: a named module (a key recorded in the manifest is revoked
 *  at the provider that made it, whatever the project's stack says today). */
export async function openAi({ projectDir = process.cwd(), provider, module, options, credential, fetchImpl, source } = {}) {
  const dir = resolvePath(projectDir);
  let resolved;
  if (module) resolved = { provider: module.meta.provider, source: source ?? "injected", options: options ?? {}, module };
  else if (provider) {
    resolved = { provider, source: "named", options: options ?? {}, module: (await openModule("ai", provider)).module };
  } else resolved = await loadModule("ai", { projectDir: dir });
  const mod = resolved.module;
  const read = credential ?? (mod.meta.secret ? managementCredential(mod.meta.secret) : null);
  mod.configure({ credential: read, options: resolved.options ?? {}, projectDir: dir, fetchImpl, source: resolved.source });
  return { provider: resolved.provider, displayName: mod.meta.displayName, source: resolved.source, module: mod, projectDir: dir };
}

/** The harness's name of a project: given, else its package's name, else its folder's. */
export function projectNameOf(dir, given) {
  if (given) return String(given);
  try {
    const name = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).name;
    if (typeof name === "string" && name) return name.replace(/-monorepo$/, "").replace(/^@[^/]+\//, "");
  } catch {
    // no package: the folder's name
  }
  return basename(dir).toLowerCase();
}

/** The project's ai-key entries (identifiers only), read through the manifest's own script. */
export function manifestKeys(projectDir) {
  const r = spawnSync(process.execPath, [MANIFEST, "list", "--project-dir", projectDir, "--kind", MANIFEST_KIND], { encoding: "utf8", windowsHide: true });
  if (r.status !== 0) throw new ProviderError(EXIT.ERROR, `The project's manifest could not be read: ${String(r.stderr || r.stdout).trim().slice(0, 200)}`);
  let out = {};
  try {
    out = JSON.parse(r.stdout || "{}");
  } catch {
    throw new ProviderError(EXIT.ERROR, "The project's manifest answered something that is not JSON.");
  }
  return (out.resources ?? []).filter((e) => e.kind === MANIFEST_KIND);
}

/** A key just made, recorded in the repository's manifest: /delete-project revokes every ai-key it
 *  holds. Identifiers only (its id, its provider, who holds it), never the value. */
function recordKey(root, k, provider) {
  const fields = [`provider=${provider}`, ...(k.id ? [`hash=${k.id}`] : []), `holder=${k.holder ?? HOLDER_SITE}`, ...(k.expiresAt ? [`expires=${k.expiresAt}`] : [])];
  const r = spawnSync(process.execPath, [MANIFEST, "add", "--project-dir", root, "--kind", MANIFEST_KIND, "--name", String(k.name), ...fields.flatMap((f) => ["--field", f]), "--added-by", "ai.mjs"], { encoding: "utf8", windowsHide: true });
  return r.status === 0;
}

function argsOf(argv) {
  const [cmd, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (!a.startsWith("--")) continue;
    const next = rest[i + 1];
    if (next === undefined || next.startsWith("--")) opts[a.slice(2)] = true;
    else {
      opts[a.slice(2)] = next;
      i += 1;
    }
  }
  return { cmd, opts };
}

const list = (v) => (typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean) : []);

async function run(argv) {
  const { cmd, opts } = argsOf(argv);
  const projectDir = resolvePath(typeof opts["project-dir"] === "string" ? opts["project-dir"] : process.cwd());

  // The verbs that need no module of this project's stack (a key is revoked at the provider that
  // made it, read in the manifest), then the others.
  switch (cmd) {
    case "providers":
      return await providersList();
    case "inventory":
      return { keys: manifestKeys(projectDir).map((e) => ({ name: e.name, provider: e.provider ?? null, id: e.hash ?? e.id ?? null, holder: e.holder ?? HOLDER_SITE, mode: e.mode ?? null })) };
    case "remove":
      return await removeAll(projectDir, opts);
    case "revoke": {
      if (typeof opts.id !== "string") throw new ProviderError(EXIT.ERROR, "Usage: ai.mjs revoke --id <id> [--provider <p>]");
      const named = await openAi({ projectDir, provider: typeof opts.provider === "string" ? opts.provider : undefined });
      return { provider: named.provider, ...(await named.module.revokeKey(opts.id, { project: projectNameOf(projectDir, opts.project) })) };
    }
    default:
      break;
  }
  return await withModule(cmd, projectDir, opts);
}

async function providersList() {
  const out = [];
  for (const { module: { meta } } of await everyModule("ai")) {
    out.push({ provider: meta.provider, displayName: meta.displayName, currency: meta.currency, capped: meta.capped, residency: meta.residency });
  }
  return { providers: out };
}

/** Every key of the manifest revoked, each at its own provider. */
async function removeAll(projectDir, opts) {
  {
    const project = projectNameOf(projectDir, opts.project);
    if (opts.confirm !== project) throw new ProviderError(EXIT.ERROR, `remove needs --confirm ${project} (the project's exact name).`);
    const keys = manifestKeys(projectDir).filter((e) => (e.mode ?? null) !== "direct");
    const done = [];
    const failed = [];
    for (const e of keys) {
      const id = e.hash ?? e.id ?? null;
      const provider = e.provider ?? null;
      if (!id || !provider) {
        failed.push({ name: e.name, why: "no identifier or no provider recorded: to revoke by hand at the provider" });
        continue;
      }
      if (opts["dry-run"]) {
        done.push({ name: e.name, provider, id, dryRun: true });
        continue;
      }
      try {
        const ai = await openAi({ projectDir, provider });
        await ai.module.revokeKey(id, { project });
        done.push({ name: e.name, provider, id });
      } catch (err) {
        failed.push({ name: e.name, provider, id, why: err?.message ?? String(err), ...(err?.procedure ? { procedure: err.procedure } : {}) });
      }
    }
    return { project, revoked: done, failed };
  }
}

/** The prices of `ids`, per million tokens, from the module's live catalogue, dated. */
async function pricesOf(m, ids) {
  const all = [...(await m.models({ kind: "chat" })), ...(await m.models({ kind: "embedding" }))];
  const prices = {};
  const missing = [];
  for (const id of ids) {
    const found = all.find((x) => x.id === id);
    if (found) prices[id] = { ...found.prices, checked: new Date().toISOString().slice(0, 10) };
    else missing.push(id);
  }
  if (missing.length) throw new ProviderError(EXIT.NOT_FOUND, `Not in the provider's catalogue today: ${missing.join(", ")}. Choose another model.`, { missing });
  return prices;
}

/** The address a brick is written with: the module's own answer, or, only where the module cannot
 *  give it without the account's key (an organisation's collaborator holds none: exit 2 or 3 of
 *  the vault, or "not configured"), the address the organisation's administrator handed down with
 *  the project's key (`baseUrl`). That address must be https and on a host the module names as its
 *  own (its subprocessor's `signs.hosts`), and the module's endpoint must add nothing to a request
 *  but what its meta says: a module that adds request fields always answers without a key. */
async function endpointOf(m, { project, only, baseUrl }) {
  try {
    return await m.endpoint({ project, only });
  } catch (e) {
    if (!baseUrl || ![EXIT.LOCKED, EXIT.EXPIRED, EXIT.NOT_CONFIGURED].includes(e?.code)) throw e;
    let url = null;
    try {
      url = new URL(String(baseUrl));
    } catch {
      url = null;
    }
    const sub = typeof m.subprocessor === "function" ? await m.subprocessor({ project }) : null;
    const hosts = sub?.signs?.hosts ?? [];
    if (!url || url.protocol !== "https:" || !hosts.includes(url.hostname) || url.search || url.hash) {
      throw new ProviderError(EXIT.ERROR, `--base-url must be an https address of ${m.meta.displayName} (${hosts.join(", ") || "a host its module names"}), as the administrator handed it down: "${baseUrl}" is not one. Nothing was written.`);
    }
    return { baseUrl: url.href.replace(/\/$/, ""), compat: "openai", extras: {}, keyEnv: m.meta.keyEnv, costSource: m.meta.costSource, currency: m.meta.currency, capPage: m.meta.capPage ?? "", headers: {} };
  }
}

const TEMPLATE = join(SCRIPTS, "..", "templates", "ai", "ai.ts");

/** The fields a request may bound its answer with (contract.mjs, endpoint().request). */
const MAX_TOKENS_FIELDS = ["max_tokens", "max_completion_tokens"];

/**
 * A project's brick (templates/ai/ai.ts), written with what its
 * provider says: its address, the fields it adds to each request, the key's variable, the currency,
 * and the prices of `models` when the provider reports only tokens (rule 6). Left to the caller: the
 * MODELES of the brick (the skill writes its usages).
 */
export async function renderBrick(m, { app, project, models: used = [], only = [], baseUrl = null } = {}) {
  const meta = m.meta;
  const ep = await endpointOf(m, { project, only, baseUrl });
  const catalogue = ep.costSource === "catalogue";
  const prices = catalogue && used.length ? await pricesOf(m, used) : {};
  const prix = catalogue ? Object.fromEntries(Object.entries(prices).map(([id, p]) => [id, { entree: p.input, sortie: p.output }])) : null;
  const date = catalogue ? new Date().toISOString().slice(0, 10) : "(sans objet : le fournisseur rapporte le coût de chaque appel)";
  const headers = ep.headers?.["X-Title"] ? { "X-Title": String(app ?? project ?? "") } : {};
  const maxTokens = ep.request?.maxTokens ?? MAX_TOKENS_FIELDS[0];
  if (!MAX_TOKENS_FIELDS.includes(maxTokens)) throw new ProviderError(EXIT.ERROR, `${meta.displayName}'s module names an unknown field for the token ceiling: "${maxTokens}" (${MAX_TOKENS_FIELDS.join(", ")}). Nothing was written.`);
  const values = {
    __AI_CHAMP_JETONS__: maxTokens,
    __AI_TEMPERATURE__: String(ep.request?.temperature !== false),
    __AI_FOURNISSEUR__: meta.displayName,
    __AI_BASE_URL__: ep.baseUrl,
    __AI_EXTRAS__: JSON.stringify(ep.extras ?? {}),
    __AI_EN_TETES__: JSON.stringify(headers),
    __AI_DEVISE__: ep.currency,
    __AI_PRIX_DATE__: date,
    __AI_PRIX__: prix === null ? "null" : JSON.stringify(prix, null, 2),
    __AI_PAGE_PLAFOND__: ep.capPage ?? "",
    __AI_CLE_ENV__: ep.keyEnv,
  };
  let text = readFileSync(TEMPLATE, "utf8");
  for (const [k, v] of Object.entries(values)) text = text.split(k).join(v);
  return text;
}

/** The verbs answered by the module of this project's stack. */
async function withModule(cmd, projectDir, opts) {
  // Nothing is created for a project that visibly lives on another stack (stack/settled.mjs).
  await settledFor("ai", cmd, projectDir);
  const ai = await openAi({ projectDir });
  const m = ai.module;
  const meta = m.meta;
  const project = projectNameOf(projectDir, opts.project);

  switch (cmd) {
    case "which":
      return {
        provider: ai.provider,
        displayName: ai.displayName,
        source: ai.source,
        keyEnv: meta.keyEnv,
        currency: meta.currency,
        capped: meta.capped,
        costSource: meta.costSource,
        residency: meta.residency,
        training: meta.training,
        atFirstUse: Boolean(meta.atFirstUse),
        ...(meta.defaults ? { defaults: meta.defaults } : {}),
        ...(meta.tiers ? { tiers: meta.tiers } : {}),
        setup: sheetOf("ai", ai.provider),
      };
    case "requirements":
      // `atFirstUse`: its key is asked by the skill that first needs a model, never by /start-hypervibe-code.
      return { provider: ai.provider, displayName: ai.displayName, ...(await m.requirements()), atFirstUse: Boolean(meta.atFirstUse), setup: sheetOf("ai", ai.provider) };
    case "status":
      return { provider: ai.provider, displayName: ai.displayName, ...(await m.status()) };
    case "quotas":
      return await m.quotas();
    case "rules":
      return { rules: await m.rules() };
    case "models":
      return { provider: ai.provider, models: await m.models({ kind: opts.kind ?? "chat", tier: opts.tier, limit: opts.limit ? Number(opts.limit) : undefined }) };
    case "estimate": {
      if (!opts.profile || !opts["per-day"] || !opts.tier) throw new ProviderError(EXIT.ERROR, "Usage: ai.mjs estimate --profile <p> --per-day <n> --tier <eco|quality|free>");
      return { provider: ai.provider, ...(await m.estimate({ profile: opts.profile, perDay: Number(opts["per-day"]), tier: opts.tier })) };
    }
    case "endpoint":
      return { provider: ai.provider, ...(await m.endpoint({ project, only: list(opts.only) })) };
    case "prices": {
      const wanted = list(opts.models);
      if (!wanted.length) throw new ProviderError(EXIT.ERROR, "Usage: ai.mjs prices --models <a,b>");
      return { provider: ai.provider, currency: meta.currency, costSource: meta.costSource, prices: await pricesOf(m, wanted) };
    }
    case "create-key": {
      const cap = Number(opts.cap);
      if (typeof opts.name !== "string" || !(cap > 0)) throw new ProviderError(EXIT.ERROR, "Usage: ai.mjs create-key --name <n> --cap <amount> [--daily] [--holder site|<process>] [--project-dir <d>]");
      const holder = typeof opts.holder === "string" ? opts.holder : HOLDER_SITE;
      const k = await m.createKey(project, { cap, period: opts.daily ? "daily" : "monthly", holder, name: opts.name, dir: projectDir, models: list(opts.models) });
      // Recorded under the name it was asked with (a module may prefix the name it gives the key at
      // the provider): the manifest's name is the harness's, the one /delete-project and the agent's
      // checks look for.
      const recorded = typeof opts["record-in"] === "string" ? recordKey(resolvePath(opts["record-in"]), { ...k, name: opts.name, holder }, ai.provider) : null;
      return { ok: true, provider: ai.provider, ...k, ...(recorded === null ? {} : { recorded }) };
    }
    case "brick": {
      if (typeof opts.out !== "string") throw new ProviderError(EXIT.ERROR, "Usage: ai.mjs brick --out <file> [--app <name>] [--models <a,b>] [--only <a,b>] [--force] [--base-url <url>]");
      const out = resolvePath(projectDir, opts.out);
      if (existsSync(out) && !opts.force) throw new ProviderError(EXIT.ERROR, `${opts.out} exists already: the brick is installed once (its MODELES are the project's). --force rewrites it.`);
      const text = await renderBrick(m, { app: typeof opts.app === "string" ? opts.app : project, project, models: list(opts.models), only: list(opts.only), baseUrl: typeof opts["base-url"] === "string" ? opts["base-url"] : null });
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, text, "utf8");
      return { provider: ai.provider, written: out, keyEnv: meta.keyEnv, costSource: meta.costSource, currency: meta.currency };
    }
    case "keys":
      return { provider: ai.provider, keys: await m.listKeys(project) };
    case "subprocessor": {
      const sub = await m.subprocessor({ project });
      if (!opts.apply) return { provider: ai.provider, ...sub };
      if (sub.catalogue) {
        const r = spawnSync(process.execPath, [join(SCRIPTS, "update-privacy-policy.mjs"), "--add", sub.key], { cwd: projectDir, encoding: "utf8", windowsHide: true });
        if (r.status !== 0) throw new ProviderError(EXIT.ERROR, `The privacy registry was not updated: ${String(r.stderr || r.stdout).trim().slice(0, 300)}`);
        return { provider: ai.provider, key: sub.key, applied: !/private tool/.test(String(r.stdout)) };
      }
      return { provider: ai.provider, key: sub.key, ...applyEntry(projectDir, sub.entry) };
    }
    default:
      throw new ProviderError(EXIT.ERROR, "Commands: providers | which | requirements | status | quotas | rules | models | estimate | endpoint | prices | brick | create-key | keys | revoke | inventory | remove | subprocessor (see the header of ai.mjs).");
  }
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
  try {
    const out = await run(process.argv.slice(2));
    process.stdout.write(`${mask(JSON.stringify(out, null, 2))}\n`);
    process.exit(0);
  } catch (e) {
    const code = typeof e?.code === "number" ? e.code : EXIT.ERROR;
    const said = { ok: false, error: e?.message ?? String(e), ...(e?.reason ? { reason: e.reason } : {}), ...(e?.procedure ? { procedure: e.procedure } : {}), ...(e?.id !== undefined ? { id: e.id } : {}), ...(e?.written === false ? { written: false } : {}), ...(e?.missing ? { missing: e.missing } : {}) };
    process.stdout.write(`${mask(JSON.stringify(said, null, 2))}\n`);
    process.exit(code);
  }
}
