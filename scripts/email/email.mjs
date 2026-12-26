#!/usr/bin/env node
// email.mjs - The email capability's facade (scripts/email/contract.mjs): how a project sends mail,
// from which domain, with which key. Skills and scripts call this, never a module.
//
// A project's sender is DETECTED from what the project holds (its key's variable, its package):
// the modules say what tells (meta.detect). One found: that module. None: the organisation's
// choice, written in the machine's stack manifest. Two found and nothing chosen: ambiguous, said
// as such, for the person to settle (S28, A25, C27), never a silent pick. Nothing at all: a sender
// is PROPOSED with its reason (proposedSender), never taken in silence.
//
//   node email.mjs providers
//   node email.mjs which [--project-dir <d>] [--domain <d>] the project's sender, and how it was told;
//        a domain of the project's own (named, else recorded in its manifest) brings forward the
//        sender the stack proposes for it (B1, 26/11/2026), never taken in silence
//   node email.mjs requirements | status | quotas | rules | subprocessor [--provider <p>] [--project-dir <d>]
//   node email.mjs domains [--provider <p>]
//   node email.mjs domain <name> [--provider <p>]
//   node email.mjs add-domain <name> [--provider <p>] [--project-dir <d>]
//        found first, created only when the account does not know it (rule 3); recorded in the
//        project's manifest
//   node email.mjs verify-domain <name> [--provider <p>] [--wait [--attempts N]]
//        with --wait, the zone's records are given time to be seen: 15 s before the first try, 30 s
//        between the next ones (N = 4 by default), the domain read back each time
//   node email.mjs records <name> [--provider <p>] [--project-dir <d>]
//        the records the provider asks for, each said present in the domain's zone or not; for a
//        zone the harness cannot read (none of that name at the zone's host, or no key of the zone's
//        host on this machine: the domain's DNS is kept elsewhere), listed all the same, each
//        `present: null`, and `byHand`: what to create where the zone lives, under the rules
//        publish-records keeps (recordsByHand)
//   node email.mjs publish-records <name> [--provider <p>] [--project-dir <d>]
//        written into the domain's zone through the zone's facade: never a second SPF or DMARC
//        under one name (one in place is kept, and said), the observation DMARC where the provider
//        asks for none and the zone has none, and a DMARC the provider asks for written at p=none
//        whatever policy it suggests (dmarcAtNone)
//   node email.mjs test <domain> --from <address at the domain> --to <the person's inbox> [--provider <p>]
//        one message whose subject carries a code, for the person to read how it was signed:
//        {code, messageId}
//   node email.mjs account-key <domain> [--publish] [--provider <p>] [--project-dir <d>]
//        where the provider also signs with the account's own key (meta.accountSignature): that key
//        read in public DNS on the account's other verified domains, and with --publish written in
//        the domain's zone, never over another record of that name; the key itself never printed
//   node email.mjs senders [--provider <p>]
//   node email.mjs add-sender --address <a> --name <n> [--provider <p>]
//   node email.mjs alert-channel [--provider <p>]          what the account proposes for the clock's
//        alerts: a proposal the person confirms, never taken (S27, A24)
//   node email.mjs templates [--provider <p>] [--project-dir <d>]   the code a project receives
//   node email.mjs template <role> [--provider <p>] [--project-dir <d>] [--write [--replace]]
//        one file, by its role (TEMPLATE_ROLES): printed, or written into the project's web folder,
//        never over a file already there unless --replace
//   node email.mjs sender-plan --provider <p> [--address <a>] [--name <n>] [--project-dir <d>]
//        the sender variables to push for a project: those it lacks, never those it has (rule 1)
//   node email.mjs project-key <project> [--domain <d>] [--provider <p>] [--project-dir <d>]
//        the project's own key (decision D1), made with the account's key and filed where this
//        harness keeps a project's keys, in this process: its id and limits are printed, never its
//        value; recorded in the project's manifest. Refused (5) when that manifest records a key of
//        the project's own at this sender already: rotate-project-key renews it
//   node email.mjs project-keys [--provider <p>] [--project-dir <d>]
//        the account's keys (names, dates, never a value), those the project's manifest records
//        marked as the project's
//   node email.mjs rotate-project-key <project> [--domain <d>] [--provider <p>] [--project-dir <d>]
//        the first of two gestures: a new key made and filed, the project's older keys listed in
//        `toRevoke` and left valid, since the live site sends with them until its next deployment;
//        `siteHasIt` says whether the filing reached the site at all. The second gesture,
//        revoke-project-key, once the site runs with the new key. The other projects' keys are
//        never touched (S30)
//   node email.mjs revoke-project-key <id> [--provider <p>] [--project-dir <d>]
//        only a key the project's manifest records as the project's
//   node email.mjs renew-project-secret <project> [--provider <p>] [--project-dir <d>]
//        a key that leaked, renewed in place where the sender can (D3, 22/11/2026): the project's
//        key its manifest records, a new value filed at once, the old one refused from that moment;
//        the site is to be deployed with it right away. A rotation without a leak is
//        rotate-project-key
//   node email.mjs held-key [--provider <p>] [--project-dir <d>]
//        which key the project holds under its key's variable, compared in this process with the
//        account's key, never printed (decision 21 of the pass before lot 9): "account" (the
//        account's own key, in a project set up before it had a key of its own), "own" (another
//        key, the project's manifest recording a key of its own at this sender), "other" (another
//        key the manifest does not record: made by a person, or an account key renewed since),
//        "none"; "legacy" (22/11/2026, A2): the project still holds the variable of a key of the
//        earlier kind (meta.env.key) while its sender files a project's key under others
//        (meta.env.projectKey), with ownAlready when it holds its own beside it; only where a
//        project's key lives in the project's environment
//   node email.mjs relaxation                               what the administrator relaxed (D1)
//   node email.mjs relax --provider <p> --by <who>
//        for a provider that cannot limit a key: accepts that each project there holds a key of
//        its own that opens the whole account (D1), written in the machine's manifest
//   node email.mjs inventory [--project-dir <d>]            the sending domains and keys the
//        project's manifest records, each read at its provider
//   node email.mjs snapshot [--project-dir <d>]             the names of the project's email
//        variables, never a value
//
// One JSON object on stdout, never a key. Exit codes: those of scripts/stack/contract.mjs (EXIT).

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, PROVIDER_NAME, ProviderError } from "../stack/contract.mjs";
import { everyModule, openModule, unusable } from "../stack/modules.mjs";
import { machineEntry } from "../stack/resolve.mjs";
import { settledFor } from "../stack/settled.mjs";
import { readProjectEnv } from "../storage/project-env.mjs";
import { manifestExistant } from "../manifest/locate.mjs";
import { applyEntry } from "../privacy/apply-entry.mjs";
import { asRecord, fqdn, recordKey, txtText } from "../dns/contract.mjs";
import * as credentials from "./credentials.mjs";
import { ADDRESS, EMAIL_RELAXATION, MANIFEST_KINDS, OBSERVATION_DMARC, TEMPLATE_ROLES, detectSender, dmarcAtNone, projectKeyValues, projectKeyVariables, proposalForDomain, proposedSender, senderPlan } from "./contract.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..");

/** The senders this machine can use: [{provider, meta, own}] (`own`: a module of the person's). */
export async function shippedProviders() {
  return (await everyModule("email")).map(({ provider, own, module }) => ({ provider, own, meta: module.meta ?? {} }));
}

/** The machine's stack manifest, whole, and its file: for what the administrator relaxed of rule 2,
 *  which is kept at its first level, beside every stack's modules (the machine's, never one
 *  stack's). The email ENTRY is never read here: `which` asks the resolver for it (machineEntry),
 *  in the stack in view when the machine carries several. */
function machineManifest(env = process.env) {
  const file = join(env.HYPERVIBE_STACK_HOME ?? homedir(), ".hypervibe", "stack.json");
  if (!existsSync(file)) return { file, manifest: {} };
  try {
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error("not a JSON object");
    return { file, manifest };
  } catch (e) {
    throw new ProviderError(EXIT.ERROR, `Unreadable stack manifest: ${file} (${e.message}). Fix or remove it.`);
  }
}

/** The packages a project's code depends on, from its package.json files (root, apps/web). */
function packagesOf(projectDir) {
  const out = new Set();
  for (const rel of ["package.json", join("apps", "web", "package.json")]) {
    const file = join(projectDir, rel);
    if (!existsSync(file)) continue;
    try {
      const pkg = JSON.parse(readFileSync(file, "utf8"));
      for (const k of ["dependencies", "devDependencies"]) for (const name of Object.keys(pkg[k] ?? {})) out.add(name);
    } catch {
      // An unreadable package.json tells nothing.
    }
  }
  return [...out];
}

/** Where the project's site lives: apps/web in a monorepo, else the project's root. */
export function webDirOf(projectDir) {
  const root = resolvePath(projectDir);
  return existsSync(join(root, "apps", "web", "package.json")) ? join(root, "apps", "web") : root;
}

/** The domain of the project's own, as its manifest records it (26/11/2026, B1): its sending
 *  domain, else the zone or a record the harness wrote for its site. null when it records none:
 *  the person may still name one (`which --domain`). */
export function projectDomain(projectDir) {
  const file = manifestExistant(projectDir);
  if (!file || file === "none") return null;
  let m;
  try {
    m = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  const all = (Array.isArray(m?.resources) ? m.resources : []).map((r) => ({ ...r, ...(r.fields ?? {}) }));
  const plain = (n) => String(n ?? "").trim().toLowerCase().replace(/\.$/, "");
  const sending = all.find((r) => r.kind === MANIFEST_KINDS.domain && plain(r.name));
  if (sending) return plain(sending.name);
  const zone = all.find((r) => r.kind === "dns-zone" && plain(r.name));
  if (zone) return plain(zone.name);
  const record = all.find((r) => r.kind === "dns-record" && plain(r.zone));
  return record ? plain(record.zone) : null;
}

/** Throws when the project relies on a sender of the person's own that cannot be used here: another
 *  sender never answers for it in silence (stack/modules.mjs, rule 4). Told by what the project
 *  holds, against what is known of each such module without running it; then by the project's
 *  manifest, for a module this computer never had. `found`: a sender that works here is recognised
 *  in the project, and only one still approved and broken stands against it. */
async function refuseAbsentSender({ dir, holds, modules, found }) {
  let absent;
  try {
    absent = await unusable("email");
  } catch (e) {
    // A damaged list of approvals stops the projects no working sender is recognised in.
    if (e?.reason === "approvals-unreadable" && found) return;
    throw e;
  }
  const shared = new Set(modules.flatMap((m) => [...Object.values(m.meta?.env ?? {}).flat(), ...(m.meta?.detect?.env ?? [])]));
  const own = Object.keys(holds.env).filter((n) => !shared.has(n) && String(holds.env[n] ?? "").trim());
  for (const a of absent) {
    if (found && (a.removed || !a.detect)) continue;
    const relies = a.detect ? detectSender(holds, [{ provider: a.provider, meta: { detect: a.detect } }]).providers.length > 0 : own.some(a.names);
    if (relies) throw a.error;
  }
  if (found) return;
  const recorded = [...recordedSenders(dir)];
  if (recorded.length && !recorded.some((p) => modules.some((m) => m.provider === p))) await openModule("email", recorded[0]);
}

/** The senders a project's manifest records its domains and its keys at. */
function recordedSenders(dir) {
  const file = manifestExistant(dir);
  if (!file || file === "none") return new Set();
  try {
    const all = JSON.parse(readFileSync(file, "utf8"))?.resources;
    return new Set((Array.isArray(all) ? all : []).filter((r) => Object.values(MANIFEST_KINDS).includes(r?.kind)).map((r) => r.provider ?? r.fields?.provider).filter((p) => PROVIDER_NAME.test(String(p ?? ""))));
  } catch {
    return new Set();
  }
}

/** The project's sender: {provider, how, ambiguous, candidates, proposed?}. `how`: "project"
 *  (detected from what it holds), "organisation" (the machine's choice), or null (none, or
 *  ambiguous). With none at all, `proposed` names the sender the one rule of choice proposes, with
 *  its reason, for the person to accept or change: it is never taken as the project's.
 *  B1 (26/11/2026): where the organisation's entry names a sender for a project that has a domain
 *  of its own (`withDomain`), a project with a domain (`domain`, else the one its manifest
 *  records) gets that sender PROPOSED, with its reason, the organisation's as the other choice
 *  (`organisation`, and `proposed.instead`): `provider` stays null until the person chooses.
 *  Without a domain, the organisation's sender, `withDomain` saying which one a domain would bring
 *  forward. */
export async function which({ projectDir = process.cwd(), env = process.env, domain = null } = {}) {
  const dir = resolvePath(projectDir);
  const modules = await shippedProviders();
  const holds = { env: readProjectEnv(dir), packages: packagesOf(dir) };
  const seen = detectSender(holds, modules);
  await refuseAbsentSender({ dir, holds, modules, found: seen.providers.length > 0 });
  if (seen.providers.length === 1) return { provider: seen.providers[0], how: "project", ambiguous: false, candidates: seen.providers };
  // The organisation's sender: the machine's email entry, in the stack in view when the machine
  // carries several (the one the project's manifest names, else HYPERVIBE_STACK_ID's), by the
  // resolver's rule. Stacks that do not name the same sender, and none in view: refused there.
  const { entry } = machineEntry("email", { projectDir: dir, env });
  const chosen = entry?.provider ?? null;
  if (seen.ambiguous) {
    return chosen && seen.providers.includes(chosen)
      ? { provider: chosen, how: "organisation", ambiguous: false, candidates: seen.providers }
      : { provider: null, how: null, ambiguous: true, candidates: seen.providers };
  }
  if (chosen) {
    const told = domain ? String(domain).trim().toLowerCase().replace(/\.$/, "") : projectDomain(dir);
    const byDomain = proposalForDomain({ entry, domain: told, modules });
    if (byDomain) return { provider: null, how: null, ambiguous: false, candidates: [], proposed: byDomain, organisation: chosen };
    // No domain told: what a domain of its own would bring forward, for the skill to ask about it.
    const later = typeof entry?.withDomain === "string" && entry.withDomain !== chosen ? modules.find((m) => m.provider === entry.withDomain) : null;
    return { provider: chosen, how: "organisation", ambiguous: false, candidates: [], ...(later ? { withDomain: { provider: later.provider, displayName: later.meta?.displayName ?? later.provider } } : {}) };
  }
  return { provider: null, how: null, ambiguous: false, candidates: [], proposed: proposedSender(modules.filter((m) => !m.own)) };
}

/** Opens a sender's module: the one named, else the project's (which). `module`, `credential`,
 *  `fetchImpl`, `env`: recettes only. */
export async function openEmail({ provider, projectDir = process.cwd(), module, credential, fetchImpl, env = process.env } = {}) {
  let mod = module;
  if (!mod) {
    let name = provider;
    if (!name) {
      const w = await which({ projectDir, env });
      if (w.ambiguous) throw new ProviderError(EXIT.ERROR, `This project holds the keys of several senders (${w.candidates.join(", ")}) and none is chosen: say which one sends. Nothing was done.`, { candidates: w.candidates });
      if (!w.provider) throw new ProviderError(EXIT.NOT_CONFIGURED, `No sender is set up for this project, nor chosen for the organisation: /add-email sets one up${w.proposed ? ` (${w.proposed.provider} proposed: ${w.proposed.reason})` : ""}.`, { ...(w.proposed ? { proposed: w.proposed } : {}) });
      name = w.provider;
    }
    if (!PROVIDER_NAME.test(String(name))) throw new ProviderError(EXIT.ERROR, `Not a sender's name: "${name}".`);
    mod = (await openModule("email", name)).module;
  }
  const read = credential ?? credentials.managementCredential(mod.meta.secret, { projectDir });
  if (typeof mod.configure === "function") mod.configure({ credential: read, fetchImpl, env, projectDir: resolvePath(projectDir) });
  // `credential`: the account's key, read once when a verb needs it (held-key compares it, in this
  // process, with the key a project holds); a function, so never in an answer.
  return { provider: mod.meta.provider, displayName: mod.meta.displayName, module: mod, projectDir: resolvePath(projectDir), env, credential: read };
}

/** The sender variables to push for a project (rule 1): what it lacks, never what it has. The
 *  address: the one given, else the module's test sender where it has one. */
export async function planSender({ provider, address = null, name = null, projectDir = process.cwd() } = {}) {
  const { module: mod } = await openEmail({ provider, projectDir, credential: () => null });
  const env = mod.meta.env ?? {};
  if (!env.sender) throw new ProviderError(EXIT.ERROR, `The email module ${provider} names no sender variable (meta.env.sender).`);
  const chosen = address ?? env.testSender ?? null;
  if (chosen !== null && !ADDRESS.test(chosen)) throw new ProviderError(EXIT.ERROR, `Not an email address: "${chosen}". Nothing was planned.`);
  const project = readProjectEnv(resolvePath(projectDir));
  const inPlace = Object.fromEntries([env.sender, env.senderName].filter(Boolean).map((k) => [k, String(project[k] ?? "").trim() || null]));
  return { provider, ...senderPlan({ sender: { address: chosen, name }, inPlace }, mod.meta) };
}

// ── the code a project receives ──────────────────────────────────────────────
/** The code a project receives from its sender, by role: {role, path, content, packages}. A role
 *  the module does not ship is an error (an unknown role, or a module without templates). */
export async function templateFor(e, role) {
  if (!TEMPLATE_ROLES.includes(role)) throw new ProviderError(EXIT.ERROR, `Not a template's role: "${role}" (${TEMPLATE_ROLES.join(", ")}).`);
  if (typeof e.module.templates !== "function") throw new ProviderError(EXIT.UNSUPPORTED, `${e.displayName} ships no code for a project.`, { procedure: e.module.meta.unsupported?.templates ?? null });
  const t = (await e.module.templates()).find((x) => x.role === role);
  if (!t) throw new ProviderError(EXIT.UNSUPPORTED, `${e.displayName} ships no ${role} for a project.`);
  return t;
}

/** One template written at its place in the project's web folder: never over a file already there
 *  unless `replace`. */
export async function writeTemplate(e, role, { replace = false } = {}) {
  const t = await templateFor(e, role);
  const dest = join(webDirOf(e.projectDir), t.path);
  if (existsSync(dest) && !replace) {
    throw new ProviderError(EXIT.ERROR, `${t.path} already exists in the project: it may hold changes of the project's own. Nothing was written (--replace replaces it, on the person's word).`, { path: t.path });
  }
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, t.content);
  // A template that reads the site's address (the reset link) needs the file that holds it (C17).
  const siteUrl = t.content.includes('from "~/lib/site-url"') ? await ensureSiteUrlFor(webDirOf(e.projectDir), e.projectDir) : null;
  // One that counts by the visitor's address needs the file that reads it where the host gives it.
  const clientIp = t.content.includes('from "~/lib/client-ip"') ? await ensureClientIpFor(webDirOf(e.projectDir), e.projectDir) : null;
  // One that looks an account up by its address needs the file that knows how.
  const accountEmail = t.content.includes('from "~/server/account-email"') ? (await import("../_account-email.mjs")).ensureAccountEmail(webDirOf(e.projectDir)) : null;
  return { role, path: t.path, written: true, packages: t.packages ?? [], ...(siteUrl ? { siteUrl } : {}), ...(clientIp ? { clientIp } : {}), ...(accountEmail ? { accountEmail } : {}) };
}

/** src/lib/client-ip.ts made ready for a template that imports it: "created", "updated", "present"
 *  or "kept". The harness's own helper, read only when needed, like the site's address below. */
async function ensureClientIpFor(webDir, projectDir) {
  const { ensureClientIp, hostClientAddress } = await import("../_client-ip.mjs");
  return ensureClientIp(webDir, { clientAddress: await hostClientAddress(projectDir) });
}

/** src/lib/site-url.ts made ready in the project's web folder for a template that imports it:
 *  "created" or "present". The harness's own helper, read only when needed: a harness that
 *  writes no project's code ships none. */
async function ensureSiteUrlFor(webDir, projectDir) {
  const { ensureSiteUrl, hostDeployment } = await import("../_site-url.mjs");
  return ensureSiteUrl(webDir, { deploymentEnv: await hostDeployment(projectDir) });
}

// ── the project's manifest ──────────────────────────────────────────────────
/** The project's email resources, as its manifest records them: {state, domains, keys}. */
export function manifestEmail(projectDir) {
  const file = manifestExistant(projectDir);
  if (!file || file === "none") return { state: "absent", domains: [], keys: [] };
  let m;
  try {
    m = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { state: "unreadable", file, domains: [], keys: [] };
  }
  const all = (Array.isArray(m?.resources) ? m.resources : []).map((r) => ({ ...r, ...(r.fields ?? {}) }));
  return {
    state: "read",
    file,
    domains: all.filter((r) => r.kind === MANIFEST_KINDS.domain && r.name).map((r) => ({ name: String(r.name).toLowerCase(), provider: r.provider ?? null })),
    keys: all.filter((r) => r.kind === MANIFEST_KINDS.key && r.id).map((r) => ({ id: String(r.id), name: r.name ?? null, provider: r.provider ?? null, domain: r.domain ?? null })),
  };
}

/** One entry added to (or removed from) the project's manifest, through its own script. */
function manifestCall(projectDir, verb, { kind, name, id, fields = {} }) {
  const args = [join(SCRIPTS, "manifest", "manifest.mjs"), verb, "--project-dir", projectDir, "--kind", kind];
  if (verb === "add") args.push("--name", name);
  if (id) args.push("--id", id);
  else if (verb === "remove") args.push("--name", name);
  for (const [k, v] of Object.entries(fields)) if (v !== null && v !== undefined && v !== "") args.push("--field", `${k}=${v}`);
  if (verb === "add") args.push("--added-by", "email");
  const r = spawnSync(process.execPath, args, { encoding: "utf8", windowsHide: true });
  if (r.status === 0) return verb === "add" ? "recorded" : "removed";
  return `${verb === "add" ? "not recorded" : "not removed"} (${(r.stdout || r.stderr || "").trim().slice(0, 200)})`;
}

export async function addDomain(e, name) {
  const out = await e.module.addDomain(String(name ?? ""));
  const manifest = manifestCall(e.projectDir, "add", { kind: MANIFEST_KINDS.domain, name: out.domain.name, fields: { provider: e.provider } });
  return { ...out, manifest };
}

// ── the records a sending domain asks for, in its zone ──────────────────────
const dmarcName = (domain) => fqdn(`_dmarc.${domain}`);
const isDmarc = (r) => r.type === "TXT" && /^v=dmarc1/i.test(txtText(r.content));

/** What the provider asks for, set against what the domain's zone holds: {zone, records: [{...,
 *  present}], dmarc}. `dns`: the zone's opened facade (scripts/dns/dns.mjs, openDns). A zone the
 *  harness cannot read (none of that name at the zone's host, or no key of the zone's host on this
 *  machine, the domain's DNS being kept elsewhere) still lists the records, each `present: null`
 *  (unknown, never "absent"), with `zone: null` and, when the zone's host could not be asked,
 *  `zoneUnread` ({code, reason}): they are created by hand where the zone lives. They were refused
 *  instead, and a domain whose DNS stays elsewhere could not be linked to its sender (final review,
 *  20/10/2026). A closed vault is still an answer of its own (2, 3). */
export async function askedRecords(e, dns, domainName) {
  const d = await e.module.domain(String(domainName ?? ""));
  if (!d) throw new ProviderError(EXIT.NOT_FOUND, `The ${e.displayName} account has no domain ${domainName}: add it first (add-domain lists its records).`);
  let zone = null;
  let zoneUnread = null;
  try {
    zone = await dns.module.zoneOf(d.name);
  } catch (err) {
    if (err?.code !== EXIT.NOT_CONFIGURED && err?.code !== EXIT.UNSUPPORTED) throw err;
    zoneUnread = { code: err.code, reason: err.message };
  }
  if (!zone) {
    return { domain: d.name, status: d.status, zone: null, ...(zoneUnread ? { zoneUnread } : {}), records: d.records.map((r) => ({ ...r, present: null })), dmarc: { inZone: null }, byHand: recordsByHand(d.name, d.records, e.module.meta) };
  }
  const have = (await dns.module.records(zone)).map(asRecord);
  const haveKeys = new Set(have.map(recordKey));
  // A record the provider asks for only where its name holds none of its type (B3, 26/11/2026):
  // `nameHolds` says the zone already has one there, which is kept.
  const records = d.records.map((r) => {
    const mine = asRecord(r);
    const present = haveKeys.has(recordKey(mine));
    const holds = r.onlyIfNone && !present ? have.some((x) => x.type === mine.type && x.name === mine.name) : false;
    return { ...r, present, ...(holds ? { nameHolds: true } : {}) };
  });
  // The zone holds none of the provider's records, and nothing else under their names (the sending
  // domain's own name and the DMARC aside, which others use): whatever the provider remembers, no
  // setup is there to work.
  const theirs = (name) => name !== d.name && name !== dmarcName(d.name);
  const bare = records.length > 0 && records.every((r) => !r.present && !(theirs(asRecord(r).name) && have.some((x) => x.name === asRecord(r).name)));
  const dmarcInZone = have.find((r) => r.name === dmarcName(d.name) && isDmarc(r)) ?? null;
  // A sending domain under the zone's apex (mail.monsite.fr in monsite.fr): the DMARC of the domain
  // it is under applies to it (its sp=, else its p=) as long as none is written at the sending
  // domain, which would replace it there (final review, 20/10/2026).
  const apex = fqdn(zone.name);
  const parent = !dmarcInZone && apex !== d.name ? have.find((r) => r.name === dmarcName(apex) && isDmarc(r)) ?? null : null;
  return { domain: d.name, status: d.status, zone: zone.name, records, bare, dmarc: dmarcInZone ? { inZone: true, content: txtText(dmarcInZone.content) } : { inZone: false, ...(parent ? { parent: { name: dmarcName(apex), content: txtText(parent.content) } } : {}) } };
}

/** What a person creates by hand where a sending domain's DNS is kept, when the harness cannot write
 *  that zone: the provider's records under the rules publishRecords keeps, said instead of applied
 *  (final review, 20/10/2026: they came out raw, a stricter DMARC and no word of the one already
 *  there). A DMARC the provider asks for is given at p=none (dmarcAtNone); the observation DMARC,
 *  where the provider asks for none, to create only where the domain has none (`onlyIfNone`); and
 *  `notes`, what to keep in mind there: one SPF and one DMARC per name. */
export function recordsByHand(domain, records, meta = {}) {
  const name = fqdn(String(domain ?? ""));
  const lowered = [];
  const out = (records ?? []).map(({ type, name: at, content, priority, purpose, onlyIfNone }) => {
    let text = content;
    if (String(type).toUpperCase() === "TXT" && /^v=dmarc1/i.test(txtText(content)) && dmarcAtNone(txtText(content)) !== txtText(content)) {
      text = dmarcAtNone(txtText(content));
      lowered.push({ name: at, asked: txtText(content), written: text });
    }
    return { type, name: at, content: text, ...(priority !== undefined ? { priority } : {}), ...(purpose ? { purpose } : {}), ...(onlyIfNone ? { onlyIfNone: true } : {}) };
  });
  if (meta?.dmarc !== true && !out.some((r) => isDmarc(asRecord(r)))) out.push({ type: "TXT", name: dmarcName(name), content: OBSERVATION_DMARC, purpose: "dmarc", onlyIfNone: true });
  return {
    records: out,
    ...(lowered.length ? { dmarcAtNone: lowered } : {}),
    notes: [
      "One SPF and one DMARC per name: where the name already holds one, merge the two (a second one makes both invalid), never add it beside.",
      `A DMARC already published for ${name}, or for the domain it is under, covers it: then none is created here unless the person wants one (one here would replace it for this name).`,
      ...(lowered.length ? ["A DMARC the provider suggests stricter is given at p=none: a stricter policy waits for a test message that passed, and the person's word."] : []),
      ...(out.some((r) => r.onlyIfNone && String(r.type).toUpperCase() !== "TXT") ? ["A record marked onlyIfNone is created only where its name holds no record of its type: an MX beside the domain's own would take part of its mail away from its mailboxes."] : []),
    ],
  };
}

/** The provider's records written into the domain's zone (rule 3): never a second DMARC under one
 *  name (the zone's own is kept, and said), the observation DMARC where the provider asks for none
 *  and the zone has none (A19); what the zone already holds is left as it is. An SPF of another
 *  value under the same name is refused by the zone, naming it: merging two policies is the
 *  person's call (S23). A domain the provider says verified receives none of its records: its
 *  setup works, and a provider may list records it no longer needs (one listed two DKIM CNAMEs as
 *  not found on an authenticated domain, 14/10/2026); only the observation DMARC may be added.
 *  Unless the zone holds none of them (`bare`): the provider then remembers a setup whose records are
 *  gone (a project deleted with its records, its domain kept at the sender, then made again: bench,
 *  25/12/2026). They are written, and `restored` says so. */
export async function publishRecords(e, dns, domainName) {
  const seen = await askedRecords(e, dns, domainName);
  // Nothing is written where the harness cannot read the zone: the zone's own code (no key on this
  // machine, 7; a harness that holds none, 6), else not found (4), the records listed.
  if (!seen.zone) {
    throw new ProviderError(seen.zoneUnread?.code ?? EXIT.NOT_FOUND, `${seen.zoneUnread ? `${seen.zoneUnread.reason} ` : `No zone answers for ${seen.domain} at the zone's host: its records cannot be written there. `}They are listed, to be written where the domain's zone lives.`, { records: seen.records });
  }
  const zone = await dns.module.zoneOf(seen.domain);
  const kept = [];
  const restored = seen.status === "verified" && seen.bare;
  const verified = seen.status === "verified" && !restored;
  // A record written only where its name holds none of its type, and its name holds one: kept out,
  // and said (B3: the MX of a sender that would take the domain's mail from its mailboxes).
  const besides = verified ? [] : seen.records.filter((r) => !r.present && r.nameHolds).map((r) => ({ type: r.type, name: r.name, why: `the name already holds a record of type ${r.type}, which is kept: this one is written only where there is none` }));
  let wanted = verified ? [] : seen.records.filter((r) => !r.present && !r.nameHolds);
  if (seen.dmarc.inZone) {
    for (const r of wanted.filter((x) => isDmarc(x) && x.name === dmarcName(seen.domain))) kept.push({ type: "TXT", name: r.name, kept: seen.dmarc.content, asked: txtText(r.content) });
    wanted = wanted.filter((x) => !(isDmarc(x) && x.name === dmarcName(seen.domain)));
  }
  // The domain the sending domain is under has a DMARC: it covers the sending domain, and nothing is
  // written at the sending domain without the person's word (a DMARC there replaces it for that
  // name: an organisation's reject or quarantine brought back to p=none in silence). Said in
  // keptDmarc, with where it lives (`at`), and what the provider asked for (`asked`, null: nothing).
  const parent = seen.dmarc.parent ?? null;
  if (parent) {
    const askedHere = wanted.filter((x) => isDmarc(x) && x.name === dmarcName(seen.domain));
    for (const r of askedHere) kept.push({ type: "TXT", name: r.name, kept: parent.content, at: parent.name, asked: txtText(r.content) });
    if (!askedHere.length) kept.push({ type: "TXT", name: dmarcName(seen.domain), kept: parent.content, at: parent.name, asked: null });
    wanted = wanted.filter((x) => !(isDmarc(x) && x.name === dmarcName(seen.domain)));
  }
  let observation = false;
  if (!seen.dmarc.inZone && !parent && e.module.meta.dmarc !== true && !seen.records.some((x) => isDmarc(x))) {
    wanted.push({ type: "TXT", name: dmarcName(seen.domain), content: OBSERVATION_DMARC, purpose: "dmarc" });
    observation = true;
  }
  // A DMARC the provider asks for is written at p=none, whatever policy it suggests (3.4.13): a
  // stricter one waits for a test message that passed, and the person's word.
  const lowered = [];
  const clean = wanted.map(({ type, name, content, priority }) => {
    let text = content;
    if (type === "TXT" && /^v=dmarc1/i.test(txtText(content)) && dmarcAtNone(txtText(content)) !== txtText(content)) {
      text = dmarcAtNone(txtText(content));
      lowered.push({ name, asked: txtText(content), written: text });
    }
    return { type, name, content: text, ...(priority !== undefined ? { priority } : {}) };
  });
  const done = clean.length ? await dns.module.putRecords(zone, clean) : { written: [], unchanged: [] };
  // What was written for the project enters its manifest, by identifier (decision D2: shown by
  // /delete-project, kept unless named). So do the provider's records the zone already holds for
  // this sending domain: a run interrupted after writing them, run again, found them there and
  // recorded nothing, and /delete-project never saw them (bench of the solo harness, 04/11/2026:
  // both DKIM CNAMEs left in the zone). Recording one already recorded only updates it.
  const { recordWritten } = await import("../dns/dns.mjs");
  const present = verified ? [] : seen.records.filter((r) => r.present).map(({ type, name, content }) => ({ type, name, content }));
  const manifest = await recordWritten(dns, zone, [...(done.written ?? []), ...present], { purpose: `email:${e.provider}` });
  return {
    domain: seen.domain,
    zone: seen.zone,
    manifest,
    ...(verified ? { verified: true, left: seen.records.filter((r) => !r.present).map((r) => ({ type: r.type, name: r.name, why: "the provider says the domain verified: nothing is written over a working setup" })) } : {}),
    ...(restored ? { restored: true } : {}),
    written: (done.written ?? []).map((r) => ({ type: r.type, name: r.name })),
    alreadyThere: seen.records.filter((r) => r.present).map((r) => ({ type: r.type, name: r.name })),
    keptDmarc: kept,
    ...(besides.length ? { keptBesides: besides } : {}),
    ...(observation ? { observationDmarc: OBSERVATION_DMARC } : {}),
    ...(lowered.length ? { dmarcAtNone: lowered } : {}),
  };
}

const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** The domain checked at the provider, the zone's records given time to be seen (3.4.13): a pause
 *  before each try (15 s, then 30 s), the domain read back each time, up to `attempts` tries. Only
 *  the provider's "not seen yet" is tried again (a refusal of the verification step, or a status
 *  that is not verified); any other refusal is said at once. {status, records?, attempts, verified} */
export async function verifyWaiting(e, name, { attempts = 4, pause = wait } = {}) {
  let last = null;
  for (let i = 0; i < attempts; i += 1) {
    await pause(i === 0 ? 15000 : 30000);
    try {
      const out = await e.module.verifyDomain(String(name ?? ""));
      if (out?.status === "verified") return { ...out, attempts: i + 1, verified: true };
      last = { out };
    } catch (err) {
      if (!(err instanceof ProviderError) || err.code !== EXIT.ERROR || err.step !== "verify") throw err;
      last = { err };
    }
  }
  if (last?.err) {
    last.err.message = `${last.err.message} (${attempts} tries over about ${Math.round((15 + 30 * (attempts - 1)) / 60)} minutes)`;
    throw last.err;
  }
  return { ...(last?.out ?? {}), attempts, verified: false };
}

/** One test message from an address at the domain to the person's inbox, its subject carrying a
 *  code to find it: {domain, to, code, messageId}. What proves a domain's setup is how that message
 *  was signed, which the person reads in their inbox (its Authentication-Results). */
export async function sendTest(e, { domain, from, to, code = randomBytes(3).toString("hex") } = {}) {
  if (typeof e.module.sendTest !== "function") throw new ProviderError(EXIT.UNSUPPORTED, `${e.displayName} sends no test message through the harness.`, { procedure: e.module.meta.unsupported?.sendTest ?? null });
  const d = fqdn(String(domain ?? ""));
  for (const [flag, value] of [["from", from], ["to", to]]) {
    if (!ADDRESS.test(String(value ?? ""))) throw new ProviderError(EXIT.ERROR, `Not an email address (--${flag}): "${value ?? ""}". Nothing was sent.`);
  }
  if (!String(from).toLowerCase().endsWith(`@${d}`)) throw new ProviderError(EXIT.ERROR, `The test is sent from an address at the domain it checks (${d}), not from ${from}. Nothing was sent.`);
  const out = await e.module.sendTest({ from: String(from).toLowerCase(), to: String(to), subject: `Hypervibe: signature test for ${d} (${code})`, text: `Test message sent by Hypervibe to check how ${d} signs its mail. Code: ${code}.`, name: d });
  return { domain: d, to: String(to), code, messageId: out?.messageId ?? null };
}

/** Where the provider also signs with the ACCOUNT's own key under one selector
 *  (meta.accountSignature), that key, read in public DNS on the account's other verified domains;
 *  with `publish`, written in this domain's zone, never over another record of that name. The key
 *  is public DNS data, yet never printed: {domain, selector, found, from, written}. */
export async function accountKey(e, dns, domainName, { publish = false, env = e.env ?? process.env } = {}) {
  const sig = e.module.meta.accountSignature;
  if (!sig?.selector) throw new ProviderError(EXIT.UNSUPPORTED, `${e.displayName} signs a domain's mail with that domain's own records only: there is no account key to publish.`);
  const domain = fqdn(String(domainName ?? ""));
  const name = fqdn(`${sig.selector}._domainkey.${domain}`);
  const { ask } = await import("../dns/public.mjs");
  const others = (await e.module.domains()).filter((d) => d.status === "verified" && d.name !== domain).map((d) => d.name);
  const unread = [];
  let found = null;
  for (const other of others) {
    const r = await ask(`${sig.selector}._domainkey.${other}`, "TXT", { env });
    if (!r.ok) {
      unread.push(other);
      continue;
    }
    const key = r.records.map((x) => txtText(x.content)).find((t) => /(^|;)\s*p=[A-Za-z0-9+/=]{40,}/.test(t));
    if (key) {
      found = { from: other, value: key };
      break;
    }
  }
  const head = { domain, selector: sig.selector, record: name };
  if (!found) {
    if (unread.length) throw new ProviderError(EXIT.ERROR, `The account's key could not be read in public DNS on ${unread.join(", ")}: nothing can be concluded.`, { procedure: sig.procedure ?? null });
    return { ...head, found: false, from: null, written: false, looked: others, ...(sig.procedure ? { procedure: sig.procedure } : {}) };
  }
  if (!publish) return { ...head, found: true, from: found.from, written: false };
  const zone = await dns.module.zoneOf(domain);
  if (!zone) throw new ProviderError(EXIT.NOT_FOUND, `No zone answers for ${domain} at the zone's host: the record ${name} is to be written where the domain's zone lives.`);
  const there = (await dns.module.records(zone)).map(asRecord).filter((r) => r.name === name);
  if (there.some((r) => r.type === "TXT" && txtText(r.content) === found.value)) return { ...head, found: true, from: found.from, written: false, alreadyThere: true };
  if (there.length) throw new ProviderError(EXIT.ERROR, `${name} already holds another record: nothing was overwritten. Show the person what is there; changing it is their call.`, { found: there.map((r) => r.type) });
  const done = await dns.module.putRecords(zone, [{ type: "TXT", name, content: found.value }]);
  const { recordWritten } = await import("../dns/dns.mjs");
  const manifest = await recordWritten(dns, zone, done.written ?? [], { purpose: `email:${e.provider}` });
  return { ...head, found: true, from: found.from, written: (done.written ?? []).length > 0, manifest };
}

// ── a project's key (decision D1) ───────────────────────────────────────────
/** Where this harness files a project's key, or why it does not: the collaborator's harness never
 *  makes one, the administrator's makes and files it with provision-project.mjs mint-email-key (its
 *  /add-email: the project's space of the vault, its site, its manifest in its repository). */
function filing() {
  if (credentials.MAKES_PROJECT_KEYS !== true) {
    throw new ProviderError(EXIT.UNSUPPORTED, "A project's key is made by the organisation's administrator, never from a collaborator's machine.");
  }
  if (typeof credentials.fileProjectKey !== "function") {
    throw new ProviderError(EXIT.UNSUPPORTED, "Here, a project's key is made and filed by the administrator's /add-email, in the organisation's space for the project.");
  }
  return credentials.fileProjectKey;
}

/** The key a project holds, and that it is one the harness can make here: the module's level. */
function makesKeys(e) {
  const pk = e.module.meta.projectKey ?? {};
  if (pk.level === "dedicated" || typeof e.module.projectKey !== "function") {
    throw new ProviderError(EXIT.UNSUPPORTED, `${e.displayName} cannot make a project's key limited to sending: a person makes a dedicated one, once the rule is relaxed for ${e.displayName} (relaxation: ${relaxation({ env: e.env }).dedicatedKeys ? "accepted" : "not accepted"}).`, { procedure: pk.procedure ?? null });
  }
}

/** The project's email resources, refused when its manifest cannot be read: the keys it records could
 *  not be told, so a rotation listed none to revoke and a revocation said "not the project's", the
 *  older keys left valid with nothing said (final review, 20/10/2026). */
function readableManifest(e) {
  const m = manifestEmail(e.projectDir);
  if (m.state === "unreadable") throw new ProviderError(EXIT.ERROR, `The project's manifest could not be read (${m.file}): the keys it records cannot be told. Nothing was done: fix or restore the file, then run it again.`);
  return m;
}

/** What a filing receives (A1, 22/11/2026): `values`, every variable of the project's key with its
 *  value, and, when there is one variable only, `name` and `value` as before. A value the module
 *  gave in another shape is refused before anything is filed (the key is then revoked). */
function filingOf(e, value) {
  const values = projectKeyValues(e.module.meta, value);
  if (!values) throw new Error(`the key's value does not hold ${projectKeyVariables(e.module.meta).join(" and ")}`);
  const names = Object.keys(values);
  return { projectDir: e.projectDir, webDir: webDirOf(e.projectDir), values, ...(names.length === 1 ? { name: names[0], value: values[names[0]] } : {}) };
}

/** The code of a project that holds its own key already: the administrator's mint-email-key
 *  (provision-project.mjs) answers the same 5. This facade answers 5 for nothing else (a vault's 4
 *  and 5 come out as 7 from the harness's credentials.mjs). */
const OWN_KEY_ALREADY = 5;

/** Makes the project's key, files it where this harness keeps it, records it in the project's
 *  manifest. The value goes from the module to the filing in this process: never printed, never on
 *  a command line. A project whose manifest records a key of its own at this sender already is
 *  never given a second one in silence (the first would stay valid, nobody the wiser): refused (5)
 *  before anything is made, like the administrator's mint-email-key; renewing it is a rotation
 *  (`replacing`, rotateProjectKey's only) (revue finale 6.M2). `file`: recettes only. */
export async function makeProjectKey(e, project, { domain = null, file = null, replacing = false } = {}) {
  makesKeys(e);
  const held = readableManifest(e).keys.filter((k) => !k.provider || k.provider === e.provider);
  const fileIt = file ?? filing();
  if (!replacing && held.length) {
    throw new ProviderError(OWN_KEY_ALREADY, `The project already holds a key of its own at ${e.displayName} (its manifest records ${held.map((k) => k.id).join(", ")}): it is never given a second one in silence. rotate-project-key renews it (the new key first, the older one revoked once the site runs with it). Nothing was done.`, { ownKeyAlready: true, recorded: held.map((k) => k.id) });
  }
  let made;
  try {
    made = await e.module.projectKey(project, { domain });
  } catch (err) {
    // A key the provider made but could not read back carries its id (keyId): it was never filed,
    // so it is revoked at once, like one that could not be filed, never left open to no one's
    // knowledge (final review, 20/10/2026). Its procedure and fallback (A3) travel with it.
    if (!err?.keyId) throw err;
    let revoked = false;
    try {
      revoked = (await e.module.revokeProjectKey(err.keyId)).revoked === true;
    } catch {
      revoked = false;
    }
    throw new ProviderError(typeof err.code === "number" ? err.code : EXIT.ERROR, `${err.message} The key ${err.keyId} was ${revoked ? "revoked at once" : "NOT revoked: revoke it by hand"}.`, { keyId: err.keyId, revoked, ...(err.procedure ? { procedure: err.procedure } : {}), ...(err.fallback ? { fallback: err.fallback } : {}) });
  }
  let filed;
  try {
    filed = await fileIt(filingOf(e, made.value));
  } catch (err) {
    // A key made and not filed is revoked at once: it would otherwise open the account to no one's
    // knowledge.
    let revoked = false;
    try {
      revoked = (await e.module.revokeProjectKey(made.key.id)).revoked === true;
    } catch {
      revoked = false;
    }
    throw new ProviderError(EXIT.ERROR, `The project's key was made but could not be filed (${err.message}); it was ${revoked ? "revoked at once" : `NOT revoked: revoke the key ${made.key.id} by hand`}.`, { keyId: made.key.id, revoked });
  }
  const manifest = manifestCall(e.projectDir, "add", { kind: MANIFEST_KINDS.key, name: made.key.name, id: made.key.id, fields: { provider: e.provider, domain: made.key.restricted?.domain ?? null } });
  return { key: made.key, filed, manifest };
}

/** The account's keys, those the project's manifest records marked as the project's. */
export async function listProjectKeys(e) {
  makesKeys(e);
  const own = readableManifest(e).keys.filter((k) => !k.provider || k.provider === e.provider);
  const ids = new Set(own.map((k) => k.id));
  const all = await e.module.projectKeys();
  return { keys: all.map((k) => ({ ...k, project: ids.has(k.id) })), recorded: own, missing: own.filter((k) => !all.some((x) => x.id === k.id)).map((k) => k.id) };
}

/** Revokes a key the project's manifest records as the project's, never another: a key the harness
 *  did not make for this project may be another project's, or the account's own.
 *  `recorded`: the project's keys as its manifest recorded them when they were read, by id, with
 *  their sender (a deletion's inventory, read moments before). The deletion of a project read its
 *  manifest at the inventory and again here, from a folder that was not always the same one, and
 *  refused a key the inventory had just shown as the project's (
 *  16/11/2026): the key stayed active at the sender. The same criterion now serves both: the key's
 *  id, recorded as the project's at this sender. */
export async function revokeRecordedKey(e, id, { recorded = null } = {}) {
  makesKeys(e);
  const live = readableManifest(e);
  const sameSender = (k) => !k.provider || k.provider === e.provider;
  let own = live.keys.find((k) => k.id === String(id) && sameSender(k));
  const fromInventory = !own && Array.isArray(recorded) ? recorded.find((k) => String(k?.id) === String(id) && sameSender(k)) : null;
  if (fromInventory) own = { id: String(fromInventory.id), name: fromInventory.name ?? null, provider: fromInventory.provider ?? null };
  if (!own) throw new ProviderError(EXIT.ERROR, `The key ${id} is not one the project's manifest records as the project's: it may be another project's, or the account's own. Nothing was revoked.`);
  const out = await e.module.revokeProjectKey(own.id);
  const inFile = live.keys.some((k) => k.id === own.id);
  const manifest = inFile ? manifestCall(e.projectDir, "remove", { kind: MANIFEST_KINDS.key, id: own.id }) : "not in this folder's manifest";
  return { id: own.id, ...out, manifest, ...(fromInventory ? { recordedBy: "inventory" } : {}) };
}

/** The project's sending domain removed at its sender, for /delete-project when the person NAMES it
 *  (18/12/2026; the remove of this contract: "a sending domain on a named request only"). Only a
 *  domain the project's manifest records at this sender (or, read from another folder, that the
 *  inventory listed from it: `recorded`), and only through a module that can say the domain serves
 *  this project alone and revoke it (domainOwner, revokeDomain), which refuses any other. Its entry
 *  leaves the manifest once it is gone. Never offered as a verb of the command line. */
export async function revokeRecordedDomain(e, name, { recorded = null } = {}) {
  if (typeof e.module.revokeDomain !== "function") {
    throw new ProviderError(EXIT.UNSUPPORTED, `${e.displayName} cannot remove a sending domain through the harness: remove it in its dashboard if you want to.`);
  }
  const wanted = String(name ?? "").trim().toLowerCase().replace(/\.$/, "");
  const live = readableManifest(e);
  const sameSender = (d) => !d.provider || d.provider === e.provider;
  const inFile = live.domains.some((d) => d.name === wanted && sameSender(d));
  const fromInventory = !inFile && Array.isArray(recorded) && recorded.some((d) => String(d?.name ?? "").toLowerCase() === wanted && sameSender(d));
  if (!inFile && !fromInventory) throw new ProviderError(EXIT.ERROR, `The sending domain ${wanted} is not one the project's manifest records at ${e.displayName}. Nothing was revoked.`);
  const out = await e.module.revokeDomain(wanted);
  const manifest = inFile ? manifestCall(e.projectDir, "remove", { kind: MANIFEST_KINDS.domain, name: wanted }) : "not in this folder's manifest";
  return { name: wanted, ...out, manifest, ...(fromInventory ? { recordedBy: "inventory" } : {}) };
}

/** Which key the project holds under its key's variable (decision 21 of the pass before lot 9, the
 *  corrective 3.4.16), compared in this process with the account's key, neither ever printed:
 *  "account", the account's own key (a project set up before it had a key of its own: whoever reads
 *  its environment, a screen shared, a host or a repository that leaks, opens the whole account);
 *  "own", another key, while the project's manifest records a key of its own at this sender;
 *  "other", another key the manifest does not record (made by a person, the only kind a sender of
 *  level "dedicated" has, or an account key renewed since); "none", no key. The account's key is
 *  read only when the project holds one. Only where a project's key lives in the project's
 *  environment (filing(): this person's harness); an unreadable manifest is refused, as for a
 *  rotation. `readEnv`: recettes only. */
export async function heldKey(e, { readEnv = readProjectEnv } = {}) {
  filing();
  const variables = projectKeyVariables(e.module.meta);
  if (!variables.length) throw new ProviderError(EXIT.UNSUPPORTED, `${e.displayName} names no variable for a project's key.`);
  const recorded = readableManifest(e).keys.filter((k) => !k.provider || k.provider === e.provider).map((k) => ({ id: k.id, name: k.name ?? null }));
  const head = { variable: variables.join(", "), variables, level: e.module.meta.projectKey?.level ?? null, recorded };
  const env = readEnv(e.projectDir);
  const isAccount = (value) => {
    const account = String((typeof e.credential === "function" ? e.credential() : null) ?? "").trim();
    return Boolean(account) && value === account;
  };
  const held = variables.filter((v) => String(env[v] ?? "").trim());
  // A2 (22/11/2026): the variable of a key of the earlier kind, where the module now files a
  // project's key under others. Either kind opens the whole account: said before the project's own.
  const legacyVariable = e.module.meta.env?.key && !variables.includes(e.module.meta.env.key) ? e.module.meta.env.key : null;
  const legacy = legacyVariable ? String(env[legacyVariable] ?? "").trim() : "";
  if (legacy) {
    const ownAlready = held.length === variables.length && recorded.length > 0;
    return { ...head, holds: isAccount(legacy) ? "account" : "legacy", legacyVariable, ownAlready };
  }
  if (!held.length) return { ...head, holds: "none" };
  if (held.length < variables.length) return { ...head, holds: "none", missing: variables.filter((v) => !held.includes(v)) };
  if (variables.length === 1 && isAccount(String(env[variables[0]]).trim())) return { ...head, holds: "account" };
  return { ...head, holds: recorded.length ? "own" : "other" };
}

/** A key that leaked, renewed in place (D3, 22/11/2026): the project's key the manifest records at
 *  this sender, its value renewed at the provider (the old one refused at once) and filed in this
 *  process. The live site cannot ask for anything with the old value from that moment: it is to be
 *  deployed with the new one at once. `file`: recettes only. */
export async function renewRecordedSecret(e, project, { file = null } = {}) {
  makesKeys(e);
  if (typeof e.module.renewProjectSecret !== "function") {
    throw new ProviderError(EXIT.UNSUPPORTED, `${e.displayName} cannot renew a project's key in place: rotate-project-key gives the project a new key, then revoke-project-key the older one.`);
  }
  const own = readableManifest(e).keys.filter((k) => !k.provider || k.provider === e.provider);
  if (own.length !== 1) {
    throw new ProviderError(EXIT.ERROR, own.length ? `The project's manifest records ${own.length} keys at ${e.displayName} (${own.map((k) => k.id).join(", ")}): revoke the older ones first (revoke-project-key), then renew the one the site holds. Nothing was renewed.` : `The project's manifest records no key of its own at ${e.displayName}: nothing to renew (project-key makes one).`);
  }
  const fileIt = file ?? filing();
  const renewed = await e.module.renewProjectSecret(own[0].id);
  let filed;
  try {
    filed = await fileIt(filingOf(e, renewed.value));
  } catch (err) {
    throw new ProviderError(EXIT.ERROR, `The key ${own[0].id} was renewed at ${e.displayName}, its old value refused already, but the new one could not be filed (${err.message}): the site cannot send until it is. Run renew-project-secret again.`, { keyId: own[0].id });
  }
  const siteHasIt = reachedSite(filed);
  return {
    key: { ...renewed.key, name: renewed.key?.name ?? own[0].name ?? project },
    filed,
    siteHasIt,
    deploy: siteHasIt === false
      ? "the site does not have the new value yet: it cannot send until it has it and is deployed with it"
      : "now: the live site sends with the token it holds, an hour at most, then cannot until it is deployed with the new value",
  };
}

/** The first of a rotation's two gestures: a new key made and filed. The project's older keys are
 *  NOT revoked here: a value changed at the host only takes effect at the site's next deployment,
 *  so the live site still sends with an older key until then, and revoking it in the same gesture
 *  cut its mail, password resets and forms included, with nothing said (final review, 20/10/2026).
 *  They come back in `toRevoke`, to revoke with revokeRecordedKey (revoke-project-key) once the
 *  site runs with the new key, its deployment followed to its end. `siteHasIt`: whether the filing
 *  reached the site at all (false: no site linked, or the host refused the value; the older keys
 *  are then the only ones the site holds). The other projects' keys are never touched (S30). */
export async function rotateProjectKey(e, project, { domain = null, file = null } = {}) {
  makesKeys(e);
  const before = readableManifest(e).keys.filter((k) => !k.provider || k.provider === e.provider);
  const made = await makeProjectKey(e, project, { domain, file, replacing: true });
  const siteHasIt = reachedSite(made.filed);
  return {
    key: made.key,
    filed: made.filed,
    manifest: made.manifest,
    siteHasIt,
    toRevoke: before.filter((k) => k.id !== made.key.id).map((k) => ({ id: k.id, name: k.name ?? null })),
    revokeWhen: siteHasIt === false
      ? "not yet: the site does not have the new key; once it has it and a deployment has finished, revoke-project-key for each key of toRevoke"
      : "once the site runs with the new key (a deployment followed to its end): revoke-project-key for each key of toRevoke",
  };
}

/** Whether a project key's filing reached its site: the person's harness says hostSkipped when the
 *  local .env alone holds it (no site linked to the folder); the administrator's, a `hosting` other
 *  than "written" when the host refused or missed it. null when the filing says neither. */
function reachedSite(filed) {
  if (!filed || typeof filed !== "object") return null;
  if (filed.hostSkipped) return false;
  if (typeof filed.hosting === "string") return filed.hosting === "written";
  if (Array.isArray(filed.filed)) return filed.filed.includes("host");
  return null;
}

// ── the administrator's relaxation of rule 2 (decision D1) ──────────────────
/** What the administrator relaxed of rule 2, as the machine's manifest records it. */
export function relaxation({ env = process.env } = {}) {
  const { manifest } = machineManifest(env);
  const r = manifest?.[EMAIL_RELAXATION.key];
  return r && typeof r === "object" && r[EMAIL_RELAXATION.field] === true ? { dedicatedKeys: true, provider: r.provider ?? null, by: r.by ?? null, at: r.at ?? null } : { dedicatedKeys: false };
}

/** The relaxation written: only for a provider whose narrowest key is "dedicated", by a person
 *  named, dated. What it accepts is in the answer. */
export async function relax({ provider, by, env = process.env, now = new Date() } = {}) {
  const mods = await shippedProviders();
  const m = mods.find((x) => x.provider === provider);
  if (!m) throw new ProviderError(EXIT.ERROR, `This harness ships no email module named "${provider}".`);
  // A provider that limits a project's key may still need a key a person makes when its API refuses
  // to make one (meta.projectKey.fallback, A3 of 22/11/2026): the relaxation is that fallback's
  // condition, never a way around the key the harness makes.
  if (m.meta.projectKey?.level !== "dedicated" && !m.meta.projectKey?.fallback) throw new ProviderError(EXIT.ERROR, `${m.meta.displayName ?? provider} limits a project's key to sending: there is nothing to relax.`);
  const who = String(by ?? "").trim();
  if (!who) throw new ProviderError(EXIT.ERROR, "Say who accepts it (--by <name>): the relaxation is written with the person's name and the day.");
  const { file, manifest } = machineManifest(env);
  // Beside the email entry, never in it: relaxing a provider does not choose it.
  manifest[EMAIL_RELAXATION.key] = { [EMAIL_RELAXATION.field]: true, provider, by: who, at: now.toISOString().slice(0, 10) };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return {
    file,
    accepted: m.meta.projectKey?.level === "dedicated"
      ? `Each project sending through ${m.meta.displayName ?? provider} holds a key of its own that opens the whole ${m.meta.displayName ?? provider} account, made by a person in its dashboard. Never the account's own key in a project.`
      : `When ${m.meta.displayName ?? provider} refuses to make a project's key limited to sending, that project holds instead a key of its own that may open the whole ${m.meta.displayName ?? provider} account, made by a person in its dashboard; a later /add-email offers it the limited key in its place. Never the account's own key in a project.`,
    ...relaxation({ env }),
  };
}

// ── inventory and snapshot (carried by the facade for every module) ─────────
/** What the project's manifest records, each read at its provider: a domain found or not, a key
 *  still listed or not. A provider that cannot be read is said so, never "gone" (rule 4). */
export async function inventory({ projectDir = process.cwd(), open = openEmail } = {}) {
  const m = manifestEmail(projectDir);
  if (m.state !== "read") return { manifest: m.state, domains: [], keys: [] };
  const byProvider = new Map();
  const opened = async (p) => {
    if (!byProvider.has(p)) {
      try {
        byProvider.set(p, { e: await open({ provider: p, projectDir }) });
      } catch (err) {
        byProvider.set(p, { error: err.message });
      }
    }
    return byProvider.get(p);
  };
  const domains = [];
  for (const d of m.domains) {
    const o = d.provider ? await opened(d.provider) : { error: "no provider recorded" };
    if (o.error) {
      domains.push({ ...d, found: null, reason: o.error });
      continue;
    }
    try {
      const got = await o.e.module.domain(d.name);
      // Whether the domain serves this project alone, where the module can tell it and revoke it
      // (domainOwner, revokeDomain): then /delete-project lists it as one the person may name.
      let owner = {};
      if (got && typeof o.e.module.domainOwner === "function" && typeof o.e.module.revokeDomain === "function") {
        try {
          const w = await o.e.module.domainOwner(d.name);
          owner = w ? { revocable: w.own === true, ...(w.scope ? { scope: w.scope } : {}) } : {};
        } catch (err) {
          owner = { revocable: null, ownerReason: err.message };
        }
      }
      domains.push({ ...d, found: Boolean(got), ...(got ? { status: got.status } : {}), ...owner });
    } catch (err) {
      domains.push({ ...d, found: null, reason: err.message, ...(err?.code ? { code: err.code } : {}) });
    }
  }
  const keys = [];
  for (const k of m.keys) {
    const o = k.provider ? await opened(k.provider) : { error: "no provider recorded" };
    if (o.error || typeof o.e?.module.projectKeys !== "function") {
      keys.push({ ...k, found: null, reason: o.error ?? "the provider lists no keys" });
      continue;
    }
    try {
      keys.push({ ...k, found: (await o.e.module.projectKeys()).some((x) => x.id === k.id) });
    } catch (err) {
      keys.push({ ...k, found: null, reason: err.message, ...(err?.code ? { code: err.code } : {}) });
    }
  }
  return { manifest: "read", file: m.file, domains, keys };
}

/** The names of the project's email variables, for /save-project: never a value. */
export async function snapshot({ projectDir = process.cwd() } = {}) {
  const env = readProjectEnv(resolvePath(projectDir));
  const names = new Set();
  for (const { meta } of await shippedProviders()) {
    for (const n of [meta.env?.key, ...projectKeyVariables(meta), meta.env?.sender, meta.env?.senderName, ...(meta.detect?.env ?? [])]) if (n && n in env) names.add(n);
  }
  if ("CONTACT_RECIPIENT_EMAIL" in env) names.add("CONTACT_RECIPIENT_EMAIL");
  return { variables: [...names].sort() };
}

// ─── CLI ─────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) flags[a.slice(2)] = true;
      else {
        flags[a.slice(2)] = next;
        i += 1;
      }
    } else positional.push(a);
  }
  return { flags, positional };
}

const USAGE = "Usage: email.mjs providers | which [--domain <d>] | requirements | status | quotas | rules | subprocessor [--provider <p>] [--apply] | domains | domain <name> | add-domain <name> | verify-domain <name> [--wait [--attempts N]] | records <name> | publish-records <name> | test <domain> --from <a> --to <inbox> | account-key <domain> [--publish] | senders | add-sender --address <a> --name <n> | alert-channel | templates | template <role> [--write [--replace]] | sender-plan --provider <p> | project-key <project> [--domain <d>] | project-keys | rotate-project-key <project> [--domain <d>] | revoke-project-key <id> | renew-project-secret <project> | held-key | relaxation | relax --provider <p> --by <who> | inventory | snapshot";
const VERBS = new Set([
  "providers", "which", "sender-plan", "relaxation", "relax", "inventory", "snapshot",
  "requirements", "status", "quotas", "rules", "subprocessor",
  "domains", "domain", "add-domain", "verify-domain", "records", "publish-records", "test", "account-key",
  "senders", "add-sender", "alert-channel", "templates", "template",
  "project-key", "project-keys", "rotate-project-key", "revoke-project-key", "renew-project-secret", "held-key",
]);
const str = (v) => (typeof v === "string" ? v : null);

async function main(argv) {
  const { flags, positional } = parseArgs(argv);
  const [verb, name] = positional;
  // An unknown verb is said before any module is opened (nothing asked anywhere).
  if (!VERBS.has(verb)) throw new ProviderError(EXIT.ERROR, USAGE);
  const projectDir = str(flags["project-dir"]) ?? process.cwd();
  switch (verb) {
    case "providers":
      return { providers: (await shippedProviders()).map(({ provider, meta }) => ({ provider, displayName: meta.displayName ?? provider, projectKey: meta.projectKey ?? null, senderVariable: meta.env?.sender ?? null, variables: { key: meta.env?.key ?? null, projectKey: projectKeyVariables(meta), sender: meta.env?.sender ?? null, ...(meta.env?.senderName ? { senderName: meta.env.senderName } : {}) }, testSender: meta.env?.testSender ?? null, free: meta.costs?.free ?? null, checked: meta.costs?.checked ?? null, ...(meta.proposal ? { proposal: meta.proposal } : {}) })) };
    case "which":
      return which({ projectDir, domain: str(flags.domain) });
    case "sender-plan":
      if (!str(flags.provider)) throw new ProviderError(EXIT.ERROR, "Usage: email.mjs sender-plan --provider <p> [--address <a>] [--name <n>] [--project-dir <d>]");
      return planSender({ provider: flags.provider, address: str(flags.address), name: str(flags.name), projectDir });
    case "relaxation":
      return relaxation();
    case "relax":
      if (!str(flags.provider)) throw new ProviderError(EXIT.ERROR, "Usage: email.mjs relax --provider <p> --by <who>");
      return relax({ provider: flags.provider, by: str(flags.by) });
    case "inventory":
      return inventory({ projectDir });
    case "snapshot":
      return snapshot({ projectDir });
    default:
      break;
  }
  // Nothing is created for a project that visibly lives on another stack (stack/settled.mjs).
  await settledFor("email", verb, projectDir);
  const e = await openEmail({ provider: str(flags.provider), projectDir });
  const mod = e.module;
  const head = { provider: e.provider, displayName: e.displayName };
  const optional = (v) => {
    if (typeof mod[v] !== "function") throw new ProviderError(EXIT.UNSUPPORTED, `${e.displayName} does not do "${v}" through its API.`, { procedure: mod.meta.unsupported?.[v] ?? null });
  };
  const zone = async () => (await import("../dns/dns.mjs")).openDns({ projectDir });
  switch (verb) {
    case "requirements":
    case "status":
    case "quotas":
    case "rules":
      if (typeof mod[verb] !== "function") throw new ProviderError(EXIT.UNSUPPORTED, `${e.displayName} does not answer "${verb}".`);
      return { ...head, ...(await mod[verb]({})) };
    case "subprocessor": {
      // The sender's entry in the project's privacy registry, worded by its module (lot 8, step 7c);
      // with --apply, written by the registry's own script, which checks it field by field.
      if (typeof mod.subprocessor !== "function") throw new ProviderError(EXIT.UNSUPPORTED, `${e.displayName} does not answer "subprocessor".`);
      const sub = await mod.subprocessor({});
      if (!flags.apply) return { ...head, ...sub };
      if (!sub.entry) throw new ProviderError(EXIT.UNSUPPORTED, `${e.displayName} gives no registry entry of its own.`);
      // A project marked as a private tool keeps no registry: `applied: false`, said (6.44).
      return { ...head, key: sub.key, ...applyEntry(webDirOf(projectDir), sub.entry) };
    }
    case "domains":
      return { ...head, domains: await mod.domains() };
    case "domain":
      return { ...head, domain: await mod.domain(String(name ?? "")) };
    case "add-domain":
      return { ...head, ...(await addDomain(e, name)) };
    case "verify-domain":
      if (flags.wait === true) return { ...head, ...(await verifyWaiting(e, name, { attempts: Math.max(1, Math.min(10, Number(flags.attempts) || 4)) })) };
      return { ...head, ...(await mod.verifyDomain(String(name ?? ""))) };
    case "records":
      return { ...head, ...(await askedRecords(e, await zone(), name)) };
    case "publish-records":
      return { ...head, ...(await publishRecords(e, await zone(), name)) };
    case "test":
      if (!name) throw new ProviderError(EXIT.ERROR, "Usage: email.mjs test <domain> --from <an address at the domain> --to <the person's inbox> [--provider <p>]");
      return { ...head, ...(await sendTest(e, { domain: name, from: str(flags.from), to: str(flags.to) })) };
    case "account-key":
      if (!name) throw new ProviderError(EXIT.ERROR, "Usage: email.mjs account-key <domain> [--publish] [--provider <p>] [--project-dir <d>]");
      return { ...head, ...(await accountKey(e, flags.publish === true ? await zone() : null, name, { publish: flags.publish === true })) };
    case "senders":
      optional("senders");
      return { ...head, senders: await mod.senders() };
    case "add-sender":
      optional("addSender");
      return { ...head, ...(await mod.addSender({ address: str(flags.address), name: str(flags.name) })) };
    case "alert-channel":
      optional("alertChannel");
      return { ...head, ...(await mod.alertChannel()), confirm: "a proposal: the person confirms the sender and the recipient before the clock uses them" };
    case "templates": {
      optional("templates");
      return { ...head, templates: (await mod.templates()).map(({ role, path, packages }) => ({ role, path, packages })) };
    }
    case "template": {
      if (!name) throw new ProviderError(EXIT.ERROR, `Name the template's role: ${TEMPLATE_ROLES.join(", ")}.`);
      if (flags.write === true) return { ...head, ...(await writeTemplate(e, name, { replace: flags.replace === true })) };
      return { ...head, ...(await templateFor(e, name)) };
    }
    case "project-key":
      if (!name) throw new ProviderError(EXIT.ERROR, "Usage: email.mjs project-key <project> [--domain <d>] [--provider <p>] [--project-dir <d>]");
      return { ...head, ...(await makeProjectKey(e, name, { domain: str(flags.domain) })) };
    case "project-keys":
      return { ...head, ...(await listProjectKeys(e)) };
    case "rotate-project-key":
      if (!name) throw new ProviderError(EXIT.ERROR, "Usage: email.mjs rotate-project-key <project> [--domain <d>] [--provider <p>] [--project-dir <d>]");
      return { ...head, ...(await rotateProjectKey(e, name, { domain: str(flags.domain) })) };
    case "revoke-project-key":
      if (!name) throw new ProviderError(EXIT.ERROR, "Name the key by its id (email.mjs project-keys shows them). Nothing was revoked.");
      return { ...head, ...(await revokeRecordedKey(e, name)) };
    case "renew-project-secret":
      if (!name) throw new ProviderError(EXIT.ERROR, "Usage: email.mjs renew-project-secret <project> [--provider <p>] [--project-dir <d>]");
      return { ...head, ...(await renewRecordedSecret(e, name)) };
    case "held-key":
      return { ...head, ...(await heldKey(e)) };
    default:
      throw new ProviderError(EXIT.ERROR, USAGE);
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
    const out = await main(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify({ ok: true, ...out })}\n`);
  } catch (e) {
    // `records`: what a sending domain asks for, carried by a refusal to write them (no zone the
    // harness can write): public DNS data, relayed so they can be created where the zone lives.
    process.stdout.write(`${JSON.stringify({ ok: false, error: e.message || String(e), ...(e.candidates ? { candidates: e.candidates } : {}), ...(e.procedure ? { procedure: e.procedure } : {}), ...(e.proposed ? { proposed: e.proposed } : {}), ...(e.keyId ? { keyId: e.keyId } : {}), ...(e.fallback ? { fallback: e.fallback } : {}), ...(Array.isArray(e.records) ? { records: e.records } : {}) })}\n`);
    process.exitCode = typeof e.code === "number" ? e.code : EXIT.ERROR;
  }
}
