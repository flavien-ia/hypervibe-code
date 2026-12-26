#!/usr/bin/env node
// host-ci.mjs - What a project's continuous integration asks of its site's host. Vercel's.
//
// Shipped by the host module (scripts/host/providers/vercel/ci/, the module's pipeline()), and
// pushed into the folder where the forge keeps a project's CI scripts: by the administrator's
// harness in an organisation's projects, by the person's (/add-collab) in a project that
// collaborators join. The project's workflows call it by that name whatever the host (CI_SCRIPT in
// scripts/host/contract.mjs): changing host changes this file, never the workflows. It speaks to
// the CI through the forge's ci-context.mjs, pushed next to it: it names no forge.
//
// It reads the three repository secrets the module's projectAccess() fills, under neutral names:
//   HOST_TOKEN  a key limited to this ONE site (rule 9), never the organisation's key
//   HOST_SPACE  the site's space at the host (its team, or the account of a personal space)
//   HOST_SITE   the site's identifier
// A value never comes as an argument (rule 2): the variables to write come from the neutral
// transport script (transport.mjs, which opened them in the same process), and a preview's own
// database address comes in the environment of the step, only its NAME given (--pass-env).
//
//   node host-ci.mjs deploy --environment production|preview [--pass-env NAME]... [--fixed-address]
//   node host-ci.mjs address
// and, for transport.mjs: the exported setVars(), readVars(), address().
//
// At Vercel (scripts/host/providers/vercel/SETUP.md#pipeline):
//   - the site is designated by VERCEL_ORG_ID and VERCEL_PROJECT_ID in the environment of
//     Vercel's command line, never by `vercel link`, which a key limited to a project cannot
//     use; the command line must be 56.3.1 or later, the first to deploy with such a key;
//   - the command line only DEPLOYS. `vercel pull` and `vercel env pull` read the account first
//     (/v2/user), which a key limited to a project may not read (404: vercel/vercel#17506,
//     measured on 28/09/2026 with 60.1.3, while `vercel deploy` works): the site and its
//     variables are read through the API, a variable at a time, the way it decrypts them;
//   - Vercel builds (no --prebuilt): a build on the runner would not see the secret variables;
//   - the repository's git metadata goes before the code is sent: Vercel refuses a deployment
//     whose commit author is not a member of its team, and collaborators are not (an
//     organisation's, or a person's). The commit, the branch and the author go in the deployment's metadata instead;
//   - after a production deployment, NEXT_PUBLIC_APP_URL is written where it is missing, with the
//     address Vercel gave (read, never composed: rule 5), for the next build.
//
// Recettes only: HYPERVIBE_HOST_API (a fake API, on the loopback only, so that the key can never
// be sent anywhere else) and HYPERVIBE_HOST_CLI (a stand-in for Vercel's command line, a .mjs).

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import * as ci from "./ci-context.mjs";

const API = (() => {
  const override = process.env.HYPERVIBE_HOST_API;
  return override && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(override) ? override : "https://api.vercel.com";
})();
const ENVIRONMENTS = ["production", "preview", "development"];
const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const isPublicVar = (name) => /^NEXT_PUBLIC_/.test(name);
const DOMAIN = ".vercel.app";
const PAGE = 100;
const MAX_PAGES = 30;
const APP_URL = "NEXT_PUBLIC_APP_URL";

/** A refusal said to the person reading the run, as it is: never a stack. */
export class CiError extends Error {}

/** Who posts the site's secrets and renews its key: the harness that set up this chain, which this
 *  file cannot know (the same script serves a person's project and an organisation's). Both
 *  gestures are said (final review, 3.4: a person was sent to an administrator they do not have). */
const POSTS_THEM = "the harness that set up this chain posts them: /add-collab in a person's project, the administrator's provision-project.mjs mint-site-key in an organisation's";
const RENEWS_IT = "The harness that set up this chain renews it: /rotate-secret in a person's project, the administrator's /rotate-tokens in an organisation's.";

// ── the site, from the repository's secrets ─────────────────────────────────
function site() {
  const token = process.env.HOST_TOKEN?.trim();
  const space = process.env.HOST_SPACE?.trim();
  const id = process.env.HOST_SITE?.trim();
  const missing = [!token && "HOST_TOKEN", !space && "HOST_SPACE", !id && "HOST_SITE"].filter(Boolean);
  if (missing.length) {
    throw new CiError(`The repository has no ${missing.join(", ")}: ${POSTS_THEM}. Nothing was done.`);
  }
  return { token, space, id };
}

// ── the API, with the site's own key ────────────────────────────────────────
const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

async function call(method, path, { query = {}, body } = {}) {
  const s = site();
  const params = new URLSearchParams();
  // A team is named; a personal space is the account itself, which the key already designates.
  for (const [k, v] of Object.entries({ ...query, teamId: s.space.startsWith("team_") ? s.space : undefined })) {
    if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
  }
  const url = `${API}${path}${params.size ? `?${params}` : ""}`;
  let last = null;
  for (const delay of [0, 2000, 5000]) {
    await sleep(delay);
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: { Authorization: `Bearer ${s.token}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
    } catch (e) {
      last = { ok: false, status: 0, data: null, message: String(e?.message || e) };
      continue;
    }
    const text = await res.text().catch(() => "");
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    last = { ok: res.ok, status: res.status, data, message: data?.error?.message ?? null };
    if (![408, 429, 502, 503, 504].includes(res.status)) return last;
  }
  return last;
}

const describe = (r) => (r.status === 0 ? r.message ?? "no answer" : `HTTP ${r.status}${r.message ? ` (${r.message})` : ""}`);

function failure(r, what) {
  if (r.status === 401 || r.status === 403) {
    return new CiError(`Vercel refused the site's key (${what}): it may have been revoked or renewed, or it is not this site's. ${RENEWS_IT}`);
  }
  return new CiError(`Vercel did not answer as expected (${what}): ${describe(r)}.`);
}

// ── variables ───────────────────────────────────────────────────────────────
async function envEntries() {
  const s = site();
  const entries = [];
  let until = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const r = await call("GET", `/v10/projects/${encodeURIComponent(s.id)}/env`, { query: { until } });
    if (!r.ok || !r.data) throw failure(r, "listing the site's variables");
    entries.push(...(r.data.envs ?? []));
    const next = r.data.pagination?.next;
    if (!next || next === until) break;
    until = next;
  }
  return entries.map((e) => ({ id: e.id, key: e.key, type: e.type, targets: Array.isArray(e.target) ? e.target : [e.target].filter(Boolean), branch: e.gitBranch ?? null }));
}

/** How a value is kept (rule 2): a public variable is readable by design; every other one is a
 *  secret, except in development, where Vercel refuses a secret: there it stays readable, and
 *  the answer says so. The same rule as the module's own setVars. */
function groupsFor(name, environments) {
  if (isPublicVar(name)) return [{ targets: environments, type: "encrypted", readable: false }];
  return [
    { targets: environments.filter((e) => e !== "development"), type: "sensitive", readable: false },
    { targets: environments.filter((e) => e === "development"), type: "encrypted", readable: true },
  ].filter((g) => g.targets.length);
}

async function patchEntry(entry, body, what) {
  const s = site();
  const r = await call("PATCH", `/v9/projects/${encodeURIComponent(s.id)}/env/${encodeURIComponent(entry.id)}`, { body });
  if (!r.ok) throw failure(r, what);
}

/** One key, one group of environments. Entries are never deleted: one that covers exactly these
 *  environments is updated in place; one inside them is updated too; one that spills over them
 *  is narrowed to its other environments, then the value is created where nothing holds it. A
 *  creation that fails puts the narrowed entries back as they were. */
async function writeOne(entries, name, value, group) {
  const s = site();
  const wanted = new Set(group.targets);
  const same = entries.filter((e) => e.key === name && !e.branch);
  const exact = same.find((e) => e.targets.length === wanted.size && e.targets.every((t) => wanted.has(t)));
  if (exact) {
    await patchEntry(exact, { value, type: group.type, target: [...wanted] }, `updating ${name}`);
    return;
  }
  const remaining = new Set(wanted);
  for (const e of same) {
    if (e.targets.length && e.targets.every((t) => wanted.has(t))) {
      await patchEntry(e, { value, type: group.type }, `updating ${name}`);
      for (const t of e.targets) remaining.delete(t);
    }
  }
  const narrowed = [];
  for (const e of same) {
    const overlap = e.targets.filter((t) => wanted.has(t));
    const outside = e.targets.filter((t) => !wanted.has(t));
    if (!overlap.length || !outside.length) continue;
    await patchEntry(e, { target: outside }, `making room for ${name}`);
    narrowed.push(e);
  }
  if (!remaining.size) return;
  const r = await call("POST", `/v10/projects/${encodeURIComponent(s.id)}/env`, { body: { key: name, value, type: group.type, target: [...remaining], gitBranch: null } });
  const refused = r.ok ? r.data?.failed ?? [] : [];
  if (!r.ok || refused.length) {
    for (const e of narrowed) {
      try {
        await patchEntry(e, { target: e.targets }, `restoring ${name}`);
      } catch {
        // Said below: the variable's older value may be missing where it was narrowed.
      }
    }
    const why = refused.length ? refused.map((f) => f.error?.message ?? f.error?.code).join("; ") : describe(r);
    throw new CiError(`Vercel did not write ${name} (${why}). Where an older entry was narrowed to make room, it was put back.`);
  }
}

/** @returns {Promise<{written: Record<string, string[]>, readable: Record<string, string[]>}>} names only */
export async function setVars(vars, { environments }) {
  const envs = [...new Set(environments ?? [])];
  if (!envs.length || envs.some((e) => !ENVIRONMENTS.includes(e))) throw new CiError(`Unknown environments: ${envs.join(", ") || "none"} (${ENVIRONMENTS.join(", ")}).`);
  const bad = Object.keys(vars ?? {}).filter((n) => !VAR_NAME.test(n));
  if (bad.length) throw new CiError(`Not a variable name: ${bad.join(", ")}.`);
  const written = {};
  const readable = {};
  for (const [name, value] of Object.entries(vars ?? {})) {
    for (const group of groupsFor(name, envs)) {
      // Read again before each write: the previous one may have narrowed an entry.
      await writeOne(await envEntries(), name, String(value), group);
      for (const t of group.targets) {
        (written[t] ??= []).push(name);
        if (group.readable) (readable[t] ??= []).push(name);
      }
    }
  }
  return { written, readable };
}

// ── Vercel's command line ──────────────────────────────────────────────────
export const VERCEL_CLI = "vercel@65.9.0";
/** Its environment: the site designated by VERCEL_ORG_ID and VERCEL_PROJECT_ID, its key in
 *  VERCEL_TOKEN (never an argument). The step's own secrets it does not need stay out. */
function cliEnv(extra = {}) {
  const s = site();
  const { HOST_TOKEN, TRANSPORT_PRIVATE_KEY, ...rest } = process.env;
  void HOST_TOKEN;
  void TRANSPORT_PRIVATE_KEY;
  return { ...rest, ...extra, VERCEL_TOKEN: s.token, VERCEL_ORG_ID: s.space, VERCEL_PROJECT_ID: s.id };
}

function cli(args, { cwd, env, stdio = ["ignore", "pipe", "pipe"] }) {
  const standIn = (process.env.HYPERVIBE_HOST_CLI ?? "").endsWith(".mjs") ? process.env.HYPERVIBE_HOST_CLI : null;
  // A fixed version, the one proven with a key limited to the project (02/11/2026): this step holds
  // the key, so it must not run whatever was published last (03/11/2026, on 3.4.22). Never
  // below 65: CLI 59 first asks for the account, which such a key is refused. Raised by hand.
  const [command, lead] = standIn ? [process.execPath, [standIn]] : ["npx", ["--yes", VERCEL_CLI]];
  const r = spawnSync(command, [...lead, ...args], { cwd, env, stdio, encoding: "utf8", timeout: 20 * 60 * 1000, windowsHide: true });
  return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "", error: r.error ?? null };
}

// CSI (colors, erase, cursor moves) and OSC (terminal hyperlinks), as deploy-output.mjs strips them.
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const stripAnsi = (s) => String(s ?? "").replace(ANSI, "");
const tail = (r) => stripAnsi(`${r.stderr}\n${r.stdout}\n${r.error?.message ?? ""}`).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-2).join(" / ").slice(0, 300);

/** A backup's read (rule 2: the caller seals the values; they are never printed). Through the
 *  API, a variable at a time: the list gives ciphertext, the read of ONE variable decrypts it
 *  (measured on 28/09/2026). A secret ("sensitive") is never given back by anyone, and is only
 *  named, as `vercel env pull` named it before a key limited to the site could no longer run it. */
export async function readVars(environment) {
  if (!ENVIRONMENTS.includes(environment)) throw new CiError(`Unknown environment: ${environment}.`);
  const s = site();
  const values = {};
  const unreadable = [];
  for (const e of await envEntries()) {
    if (e.branch || !e.targets.includes(environment)) continue;
    if (e.type === "sensitive" || e.type === "secret") {
      unreadable.push(e.key);
      continue;
    }
    const r = await call("GET", `/v1/projects/${encodeURIComponent(s.id)}/env/${encodeURIComponent(e.id)}`);
    if (!r.ok || !r.data) throw failure(r, `reading the ${environment} variable ${e.key}`);
    const value = r.data.decrypted === false || typeof r.data.value !== "string" ? "" : r.data.value;
    if (value === "") unreadable.push(e.key);
    else values[e.key] = value;
  }
  return { values, unreadable };
}

// ── the address, read at the host ───────────────────────────────────────────
/** The production address, read (rule 5): a domain of the person's wins over Vercel's own.
 *  null while the site was never deployed to production. */
export async function address() {
  const s = site();
  const r = await call("GET", `/v9/projects/${encodeURIComponent(s.id)}`);
  if (!r.ok || !r.data) throw failure(r, "reading the site");
  const aliases = [...(r.data.targets?.production?.alias ?? [])];
  if (!aliases.length) return null;
  const own = aliases.find((a) => !a.endsWith(DOMAIN));
  return { url: `https://${own ?? aliases[0]}`, aliases: aliases.map((a) => `https://${a}`) };
}

// ── the fixed address of a branch's preview (Enterprise 2.5.16) ────────────────
// An organisation's preview workflow asks for it (--fixed-address): each deployment gets a new
// generated address, and a collaborator working on `collab/<account>` keeps ONE open, the same at
// every push: <project>-<branch>.vercel.app. The rule of the name is written twice, here and in
// the module's index.mjs (this file travels alone into the repository), and
// tests/test-preview-fixed-address.mjs holds the two to the same cases.
const LABEL_MAX = 63;
/** A part of the name: lowered, accents dropped, anything else than a-z 0-9 made a hyphen. */
const slugPart = (text) => String(text ?? "").normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const shortDigest = (text) => createHash("sha256").update(String(text)).digest("hex").slice(0, 6);
/** A DNS label holds 63 characters: a longer one is cut and ends with a digest of the whole. */
const fitLabel = (label) => (label.length <= LABEL_MAX ? label : `${label.slice(0, LABEL_MAX - 7).replace(/-+$/, "")}-${shortDigest(label)}`);
/** The fixed names of a branch's preview, in the order they are tried: the plain one, then the one
 *  that carries a digest of the site's id (*.vercel.app is one namespace for every Vercel account:
 *  the plain one may be someone else's, and Vercel never hands over another account's name). */
export function previewAliasNames(project, branch, siteId = "") {
  const p = slugPart(project);
  const b = slugPart(branch);
  if (!p || !b) return [];
  const names = [`${fitLabel(`${p}-${b}`)}${DOMAIN}`];
  if (siteId) names.push(`${fitLabel(`${p}-${b}-${shortDigest(siteId)}`)}${DOMAIN}`);
  return names;
}

/** Attach this preview to its branch's fixed address, with the site's own key, through the API
 *  (the command line reads the account first for some gestures, which a key limited to the site
 *  may not read: see the header). A name another site of the same space holds is never moved:
 *  Vercel's « assign an alias » takes a name from the deployment that had it (its documentation,
 *  read on 02/12/2026). Never throws: the preview is already online. */
async function attachFixedAddress(url, { project, branch, siteId }) {
  const names = previewAliasNames(project, branch, siteId);
  if (!names.length) return { ok: false, reason: "the site's or the branch's name gives no name to use" };
  const deployment = String(url).replace(/^https:\/\//, "");
  const refused = [];
  for (const name of names) {
    // 404: free. Held by this site: given again (the next push moves it). Held by another site of
    // the space: never taken. Any other answer (a key limited to the site may not read another
    // site's name): Vercel is asked, and refuses what this key may not do.
    const held = await call("GET", `/v4/aliases/${encodeURIComponent(name)}`);
    if (held.ok && held.data?.projectId && held.data.projectId !== siteId) {
      refused.push(`${name}: another site's`);
      continue;
    }
    const r = await call("POST", `/v2/deployments/${encodeURIComponent(deployment)}/aliases`, { body: { alias: name } });
    if (r.ok || (r.status === 409 && /already assigned to the given deployment/i.test(r.message ?? ""))) return { ok: true, alias: name, url: `https://${name}` };
    // Taken elsewhere (« not allowed to be used », « already in use »), or refused to this key: the next name.
    if (r.status === 409 || r.status === 403 || /already in use|not allowed/i.test(r.message ?? "")) {
      refused.push(`${name}: ${describe(r)}`);
      continue;
    }
    return { ok: false, reason: `Vercel did not give the name ${name} (${describe(r)})` };
  }
  return { ok: false, reason: `no fixed name could be had (${refused.join("; ")})` };
}

// ── deploy ──────────────────────────────────────────────────────────────────

/** After a production deployment: NEXT_PUBLIC_APP_URL where it is missing, with the address the
 *  host gave, for the next build (the first one used the app's own fallback). A variable already
 *  there (a domain of the person's, set by /add-domain) is never replaced. Never fails the run. */
async function ensureAppUrl() {
  try {
    const a = await address();
    if (!a) {
      ci.warning("The site has no production address yet: NEXT_PUBLIC_APP_URL was not written.");
      return null;
    }
    const entries = await envEntries();
    const missing = ["production", "preview"].filter((t) => !entries.some((e) => e.key === APP_URL && !e.branch && e.targets.includes(t)));
    if (missing.length) {
      await setVars({ [APP_URL]: a.url }, { environments: missing });
      console.log(`${APP_URL} written (${missing.join(", ")}): ${a.url}. The next build carries it.`);
    }
    ci.notice("Site address", a.url);
    return a.url;
  } catch (e) {
    ci.warning(`${APP_URL} could not be checked: ${e.message}`);
    return null;
  }
}

export async function deploy({ environment, passEnv = [], fixedAddress = false, cwd = process.cwd() }) {
  if (!["production", "preview"].includes(environment)) throw new CiError(`deploy takes --environment production or preview, not "${environment ?? ""}".`);
  for (const name of passEnv) {
    if (!VAR_NAME.test(name)) throw new CiError(`Not a variable name: ${name}.`);
    if (!process.env[name]) throw new CiError(`${name} is not in the environment of this step: nothing was deployed.`);
  }
  // 1. The site, read with ITS key through the API: a refused key stops here, before anything is
  //    sent. Never `vercel pull`, which a key limited to the site cannot run (see the header).
  const s = site();
  const read = await call("GET", `/v9/projects/${encodeURIComponent(s.id)}`);
  if (!read.ok || !read.data) {
    throw new CiError(`Vercel did not let the site's key read the site (${describe(read)}). The key may be missing, revoked or not this site's. ${RENEWS_IT}`);
  }
  // 2. The git metadata out: Vercel checks the commit's author against its team. The commit is
  //    said in the deployment's metadata instead.
  rmSync(join(cwd, ".git"), { recursive: true, force: true });
  const made = ci.commit();
  const meta = [["commitSha", made.sha], ["commitRef", made.branch], ["commitActor", made.actor]]
    .filter(([, v]) => v)
    .flatMap(([k, v]) => ["--meta", `${k}=${v}`]);
  // 3. The variables given by NAME: the command line reads their values in its own environment.
  const pass = passEnv.flatMap((name) => ["--env", name, "--build-env", name]);
  const extra = Object.fromEntries(passEnv.map((name) => [name, process.env[name]]));
  const r = cli(["deploy", ...(environment === "production" ? ["--prod"] : []), ...pass, ...meta], { cwd, env: cliEnv(extra), stdio: ["ignore", "pipe", "inherit"] });
  if (r.status !== 0) throw new CiError(`The ${environment} deployment failed${tail(r) ? ` (${tail(r)})` : ""}: its build log is on the deployment's page at Vercel.`);
  const url = stripAnsi(r.stdout).split(/\s+/).filter((w) => /^https:\/\/\S+$/.test(w)).pop() ?? null;
  if (!url) throw new CiError("Vercel's command line deployed, but printed no address: follow the deployment on the site's page at Vercel.");
  ci.output("url", url);
  // An organisation's preview: its branch's fixed address (--fixed-address). A name it cannot have
  // is a warning with this deployment's address, never a failed run.
  let fixed = null;
  if (environment === "preview" && fixedAddress) {
    const got = made.branch ? await attachFixedAddress(url, { project: read.data.name, branch: made.branch, siteId: s.id }) : { ok: false, reason: "the run does not say its branch" };
    if (got.ok) {
      fixed = got.url;
      ci.output("stable_url", fixed);
      // For a machine that follows the run through the forge (scripts/forge: waitDeployment reads
      // the run's notes), and for whoever reads the log.
      ci.notice("Fixed address", fixed);
      console.log(`PREVIEW_STABLE_URL=${fixed}`);
    } else {
      ci.warning(`The preview's fixed address could not be set: ${got.reason}. The preview is online at ${url}.`);
    }
  }
  ci.summary([`### ${environment === "production" ? "Production" : "Preview"}`, "", ...(fixed ? [`Fixed address, the same at every push: ${fixed}`, "", `This deployment: ${url}`] : [url])]);
  // Said as the run's annotation too: a machine that follows the run through the forge reads it
  // there (scripts/forge: waitDeployment), never in the log.
  ci.notice("Deployment", url);
  console.log(url);
  const appUrl = environment === "production" ? await ensureAppUrl() : null;
  return { url, appUrl, ...(fixed ? { fixedUrl: fixed } : {}) };
}

// ── the command ─────────────────────────────────────────────────────────────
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

function isMain() {
  return launchedDirectly();
}

async function main(argv) {
  const [verb, ...rest] = argv;
  const flags = { passEnv: [] };
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === "--environment") flags.environment = rest[++i];
    else if (rest[i] === "--pass-env") flags.passEnv.push(rest[++i]);
    else if (rest[i] === "--fixed-address") flags.fixedAddress = true;
    else throw new CiError(`Unknown argument: ${rest[i]}.`);
  }
  if (verb === "deploy") return deploy(flags);
  if (verb === "address") {
    const a = await address();
    console.log(a ? a.url : "The site has no production address yet.");
    if (a) ci.output("url", a.url);
    return a;
  }
  throw new CiError("Usage: host-ci.mjs deploy --environment production|preview [--pass-env NAME]... [--fixed-address] | address");
}

if (isMain()) {
  try {
    await main(process.argv.slice(2));
  } catch (e) {
    ci.error(e instanceof CiError ? e.message : `host-ci.mjs stopped: ${e?.message || e}`);
    process.exitCode = 1;
  }
}
