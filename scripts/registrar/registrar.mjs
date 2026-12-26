#!/usr/bin/env node
// registrar.mjs - The registrar capability's facade (scripts/registrar/contract.mjs): where a domain
// is registered, and the nameservers it points to. Skills and scripts call this, never a module.
//
// A registrar is DETECTED, domain by domain (rule 1): `detect` reads the domain's public
// registration data (RDAP) and names the module of its registrar, or says that none is shipped,
// with what the data says. A gesture then opens THAT module by its name, configured with its keys
// where this harness keeps them (scripts/registrar/credentials.mjs). A subdomain's registrar is its
// registered domain's: the data is read from the name given up to the first name the registry
// knows.
//
//   node registrar.mjs providers
//   node registrar.mjs detect <domain>
//   node registrar.mjs check --provider <p>
//   node registrar.mjs name-servers <domain> [--provider <p>]
//   node registrar.mjs set-name-servers <domain> <ns> <ns> [<ns>...] [--provider <p>]
//   node registrar.mjs records <domain> [--provider <p>]          the zone it serves itself (D3)
//   node registrar.mjs put-record <domain> [--replace] [--provider <p>] [--purpose <word>] [--project-dir <d>]
//                                                                 one record, as JSON on stdin
//   node registrar.mjs delete-record <domain> <id> [--provider <p>] [--project-dir <d>]
//                                                                 one record, by its identifier
//        these three act on the zone of the REGISTERED domain: a subdomain given is brought back to
//        the domain the registry knows (detected); with --provider, nothing is detected and the name
//        given must be that domain (the skills pass the `apex` of dns.mjs cut). The record written
//        enters the project's manifest by its identifier (a `dns-record` whose `at` is the registrar,
//        decision D2, as the zone's facade records its own), what it replaced or deleted leaves it:
//        /delete-project shows it, and keeps it unless the person names it
//   node registrar.mjs redirect <domain> --to https://www.<domain> [--replace] [--provider <p>]
//        the BARE domain sent to one of its own names by the registrar's web redirection (a stack
//        that keeps the zone at the registrar: the site answers `www`); what answers the bare domain
//        as an address is named (`conflicts`), and removed only with --replace
//   node registrar.mjs procedure <provider> [<anchor>]            a step of its SETUP.md, to show
//
// Without --provider, the detected registrar's module. One JSON object on stdout, never a key.
// Exit codes: those of scripts/stack/contract.mjs (EXIT): 0 done, 1 an error, 2 and 3 a closed vault,
// 4 absent, 6 not supported (with the procedure), 7 not set up (no module for this registrar, or
// its keys are not filed).
//
// Recettes only: HYPERVIBE_RDAP_URL, a fake registration service on the loopback (anything else is
// ignored).

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { EXIT, PROVIDER_NAME, ProviderError } from "../stack/contract.mjs";
import { everyModule } from "../stack/modules.mjs";
import { manifestExistant } from "../manifest/locate.mjs";
import * as credentials from "./credentials.mjs";
import { DOMAIN, nameServerList } from "./contract.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROVIDERS = join(HERE, "providers");
const RDAP = "https://rdap.org/domain/";
export const RDAP_AGENT = "hypervibe-harness (+https://hypervibe.fr)";
/** What the drift watch probes for registration data (hypervibe-watch, outside the harness; lot 8
 *  step 8j): rdap.org asked about a domain that does not move, with this User-Agent, as detect()
 *  asks. */
export const DRIFT = Object.freeze([
  Object.freeze({
    id: "rdap",
    label: "Registration data (rdap.org)",
    url: `${RDAP}example.com`,
    headers: { "user-agent": RDAP_AGENT },
    expect: [200],
    capture: [{ from: "json", path: "objectClassName", as: "objectClassName" }],
  }),
]);
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;

/** The registrars this harness ships: [{provider, meta}]. */
export async function shippedProviders() {
  return (await everyModule("registrar")).map(({ provider, module }) => ({ provider, meta: module.meta ?? {} }));
}

/** Where registration data is read: rdap.org, which sends each question to the registry of the
 *  domain's extension, or a recette's fake on the loopback. */
export function rdapBase(env = process.env) {
  return env.HYPERVIBE_RDAP_URL && LOOPBACK.test(env.HYPERVIBE_RDAP_URL) ? `${env.HYPERVIBE_RDAP_URL}/domain/` : RDAP;
}

/** The registrar a registration record names: {name, ianaId}. */
function registrarOf(record) {
  const entity = (record?.entities ?? []).find((e) => (e.roles ?? []).includes("registrar"));
  if (!entity) return null;
  const fn = (entity.vcardArray?.[1] ?? []).find((f) => f?.[0] === "fn")?.[3] ?? null;
  const iana = (entity.publicIds ?? []).find((p) => /iana/i.test(String(p.type ?? "")))?.identifier ?? null;
  return { name: fn ? String(fn) : null, ianaId: iana && /^\d+$/.test(String(iana)) ? Number(iana) : null };
}

/** The module that recognises a registrar (meta.rdap: its IANA identifiers, else its names). */
export function moduleFor(registrar, modules) {
  if (!registrar) return null;
  return (
    modules.find(({ meta }) => registrar.ianaId !== null && (meta.rdap?.ianaIds ?? []).includes(registrar.ianaId)) ??
    modules.find(({ meta }) => registrar.name && (meta.rdap?.names ?? []).some((re) => re.test(registrar.name))) ??
    null
  );
}

/** A domain's registrar, from its public registration data (rule 1): {domain, registered, registrar,
 *  provider} where `registered` is the name the registry knows (a subdomain's registered domain)
 *  and `provider` the shipped module, or null. Throws on a failed read: never "unknown" for "not
 *  read". */
export async function detect(domain, { env = process.env, fetchImpl = fetch } = {}) {
  if (!DOMAIN.test(String(domain ?? ""))) throw new ProviderError(EXIT.ERROR, `Not a domain: "${domain ?? ""}". Nothing was read.`);
  const labels = domain.split(".");
  for (let i = 0; i <= labels.length - 2; i += 1) {
    const name = labels.slice(i).join(".");
    let res;
    try {
      // A User-Agent of its own: rdap.org answers 403 to Node's default request (tried on
      // 14/10/2026), which would have made every detection fail.
      res = await fetchImpl(`${rdapBase(env)}${encodeURIComponent(name)}`, { headers: { accept: "application/rdap+json, application/json", "user-agent": RDAP_AGENT }, redirect: "follow", signal: AbortSignal.timeout(20000) });
    } catch (e) {
      throw new ProviderError(EXIT.ERROR, `The registration data of ${name} could not be read (${e.message}). Nothing can be concluded.`);
    }
    if (res.status === 404) continue;
    if (!res.ok) throw new ProviderError(EXIT.ERROR, `The registration data of ${name} could not be read (HTTP ${res.status}). Nothing can be concluded.`);
    let record;
    try {
      record = await res.json();
    } catch {
      throw new ProviderError(EXIT.ERROR, `The registration data of ${name} is not readable. Nothing can be concluded.`);
    }
    const registrar = registrarOf(record);
    const found = moduleFor(registrar, await shippedProviders());
    return { domain, registered: name, registrar, provider: found?.provider ?? null };
  }
  // rdap.org answers 404 for a domain no registry knows AND for every domain of an extension that
  // publishes no registration data at all (google.de, google.es, google.ch, google.it, google.io,
  // tried on 20/10/2026): absent from IANA's bootstrap, it cannot be asked. Nothing can be concluded
  // from this alone, and the message says so (final review, 20/10/2026).
  throw new ProviderError(EXIT.NOT_FOUND, `No registry answered for ${domain}: either it is not registered, or its extension publishes no registration data (rdap.org answers the same for both). If public DNS shows nameservers for it, it is registered: ask who its registrar is.`);
}

/** Opens a registrar's module by its NAME (detected, or given), configured with its keys.
 *  `module`, `credential`, `fetchImpl`, `env`: recettes only. */
export async function openRegistrar({ provider, module, credential, fetchImpl, env = process.env } = {}) {
  let mod = module;
  if (!mod) {
    if (!PROVIDER_NAME.test(String(provider ?? ""))) throw new ProviderError(EXIT.ERROR, `Not a registrar's name: "${provider ?? ""}".`);
    const index = join(PROVIDERS, provider, "index.mjs");
    if (!existsSync(index)) throw new ProviderError(EXIT.NOT_CONFIGURED, `This harness ships no registrar module named "${provider}": the change is made by hand, at the registrar.`);
    mod = await import(pathToFileURL(index).href);
  }
  const read = credential ?? (mod.meta.secret ? credentials.managementCredential(mod.meta.secret) : () => null);
  if (typeof mod.configure === "function") mod.configure({ credential: read, fetchImpl, env });
  return { provider: mod.meta.provider, displayName: mod.meta.displayName, module: mod };
}

/** A step of a module's procedure (its SETUP.md, from the heading `anchor` to the next heading of
 *  the same level), for a skill to show the person (rule 6). */
export function procedure(provider, anchor = null) {
  if (!PROVIDER_NAME.test(String(provider ?? ""))) throw new ProviderError(EXIT.ERROR, `Not a registrar's name: "${provider ?? ""}".`);
  const file = join(PROVIDERS, provider, "SETUP.md");
  if (!existsSync(file)) throw new ProviderError(EXIT.NOT_FOUND, `No procedure for "${provider}".`);
  const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  if (!anchor) return { provider, text };
  const lines = text.split("\n");
  // A heading's anchor: the one it names ({#anchor}, as the modules' procedures write them), else its words.
  const slug = (h) => /\{#([A-Za-z0-9-]+)\}\s*$/.exec(h)?.[1].toLowerCase() ?? h.replace(/^#+\s*/, "").trim().toLowerCase().replace(/[^\p{L}\p{N} -]/gu, "").replace(/\s+/g, "-");
  const start = lines.findIndex((l) => /^#{1,6}\s/.test(l) && slug(l) === String(anchor).toLowerCase());
  if (start < 0) throw new ProviderError(EXIT.NOT_FOUND, `No section "${anchor}" in the procedure of ${provider}.`);
  const level = /^#+/.exec(lines[start])[0].length;
  const end = lines.findIndex((l, i) => i > start && /^#{1,6}\s/.test(l) && /^#+/.exec(l)[0].length <= level);
  return { provider, anchor, text: lines.slice(start, end < 0 ? undefined : end).join("\n").trim() };
}

// ─── CLI ─────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--replace") flags.replace = true;
    else if (a.startsWith("--")) {
      flags[a.slice(2)] = argv[i + 1];
      i += 1;
    } else positional.push(a);
  }
  return { flags, positional };
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
}

/** The module of a gesture on `domain`: the one named, else the detected one; and `zone`, the domain
 *  the registry knows (a subdomain's registered domain, read by detection; the name given when the
 *  module is named, nothing being detected). `env`, `fetchImpl`, `open`: recettes only. */
async function moduleOf(domain, flags, { env = process.env, fetchImpl = fetch, open = openRegistrar } = {}) {
  if (flags.provider) return { ...(await open({ provider: flags.provider })), zone: domain };
  const found = await detect(domain, { env, fetchImpl });
  if (!found.provider) {
    throw new ProviderError(EXIT.NOT_CONFIGURED, `${domain} is registered at ${found.registrar?.name ?? "a registrar the data does not name"}, for which this harness ships no module: the change is made by hand, at the registrar.`, { registrar: found.registrar });
  }
  return { ...(await open({ provider: found.provider })), zone: found.registered };
}

/** One entry of a project's manifest added or removed through its own script (never written here by
 *  hand): null when done, else what the script answered. Asynchronous, as the zone's facade does it:
 *  a blocking child process would freeze a recette's fakes in this process. */
function manifestCall(projectDir, args) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [join(HERE, "..", "manifest", "manifest.mjs"), ...args, "--project-dir", projectDir], { windowsHide: true });
    let said = "";
    child.stdout.on("data", (d) => (said += d));
    child.stderr.on("data", (d) => (said += d));
    child.on("error", (e) => done(String(e?.message ?? e).slice(0, 200)));
    child.on("close", (code) => done(code === 0 ? null : (said || `exit ${code}`).trim().slice(0, 200)));
  });
}

/** The manifest's entries of records a registrar no longer holds (replaced, or deleted): only entries
 *  the manifest holds, by their identifier; nothing else of it is touched. */
async function forgetAtRegistrar(projectDir, ids) {
  const file = projectDir ? manifestExistant(projectDir) : null;
  if (!file || !ids?.length) return [];
  let held;
  try {
    held = new Set((JSON.parse(readFileSync(file, "utf8")).resources ?? []).filter((r) => r.kind === "dns-record" && r.id).map((r) => String(r.id)));
  } catch {
    return [];
  }
  const forgotten = [];
  for (const id of ids.map(String).filter((x) => held.has(x))) if (!(await manifestCall(projectDir, ["remove", "--kind", "dns-record", "--id", id]))) forgotten.push(id);
  return forgotten;
}

/** The record a registrar has just written for a project, in the project's manifest by its
 *  identifier (decision D2, as the zone's facade records the zone host's): a `dns-record` in the
 *  registered domain's zone, `at` the registrar, with its type and what it is for (`purpose`), never
 *  its value; what it replaced leaves the manifest. /delete-project then shows it, and keeps it
 *  unless the person names it: a CNAME left at a registrar after the site is gone points at nothing
 *  (final review, 20/10/2026). A project without a manifest records nothing, and says so. */
export async function recordAtRegistrar(projectDir, provider, zone, out, { purpose = null } = {}) {
  if (!projectDir || !manifestExistant(projectDir)) return { manifest: "absent", recorded: [] };
  const forgotten = await forgetAtRegistrar(projectDir, (out?.replaced ?? []).map((r) => r?.id).filter(Boolean));
  const w = out?.written;
  const tail = forgotten.length ? { forgotten } : {};
  if (!w?.id) return { manifest: "read", recorded: [], notRecorded: [{ type: w?.type ?? null, name: w?.name ?? null, why: "not read back with an identifier" }], ...tail };
  const name = String(w.name ?? "").trim().toLowerCase().replace(/\.$/, "");
  const entry = { type: String(w.type).toUpperCase(), name, id: String(w.id) };
  const failed = await manifestCall(projectDir, ["add", "--kind", "dns-record", "--name", name, "--id", entry.id, "--field", `zone=${zone}`, "--field", `type=${entry.type}`, "--field", `at=registrar:${provider}`, ...(purpose ? ["--field", `purpose=${purpose}`] : []), "--added-by", "registrar"]);
  return failed ? { manifest: "read", recorded: [], notRecorded: [{ ...entry, why: failed }], ...tail } : { manifest: "read", recorded: [entry], ...tail };
}

/** One gesture on the zone a registrar serves itself (D3): "records", "put-record" (`record`, with
 *  `replace`) or "delete-record" (`id`). The module receives the domain whose zone it serves, the
 *  registered one, never a subdomain: its API answers for the domain the account holds, and asked
 *  about `app.example.fr` it said the account did not hold it (final review, 20/10/2026). The
 *  answer keeps the name given (`domain`) and says the zone when it differs. `projectDir`: the
 *  project whose manifest records what put-record writes and forgets what is replaced or deleted
 *  (recordAtRegistrar), with `purpose`. `flags`: {provider}; `env`, `fetchImpl`, `open`: recettes
 *  only. */
export async function zoneGesture(verb, domain, { flags = {}, record = null, replace = false, id = null, projectDir = null, purpose = null, to = null, ...rest } = {}) {
  const opts = { ...rest, to };
  const r = await moduleOf(domain, flags, rest);
  const head = { provider: r.provider, domain, ...(r.zone !== domain ? { zone: r.zone } : {}) };
  if (verb === "records") {
    if (typeof r.module.records !== "function") throw new ProviderError(EXIT.UNSUPPORTED, `${r.displayName} cannot read its zone through the harness.`, { procedure: r.module.meta.unsupported?.records ?? null });
    return { ...head, records: await r.module.records(r.zone) };
  }
  if (verb === "put-record") {
    if (typeof r.module.putRecord !== "function") throw new ProviderError(EXIT.UNSUPPORTED, `${r.displayName} cannot write in its zone through the harness.`, { procedure: r.module.meta.unsupported?.putRecord ?? null });
    const out = await r.module.putRecord(r.zone, record, { replace });
    return { ...head, ...out, ...(projectDir ? { manifest: await recordAtRegistrar(projectDir, r.provider, r.zone, out, { purpose }) } : {}) };
  }
  if (verb === "delete-record") {
    if (typeof r.module.deleteRecord !== "function") throw new ProviderError(EXIT.UNSUPPORTED, `${r.displayName} cannot remove a record of its zone through the harness.`, { procedure: r.module.meta.unsupported?.deleteRecord ?? null });
    const out = await r.module.deleteRecord(r.zone, String(id));
    const forgotten = projectDir && out?.deleted !== undefined ? await forgetAtRegistrar(projectDir, [String(id)]) : [];
    return { ...head, id: String(id), ...out, ...(forgotten.length ? { forgotten } : {}) };
  }
  if (verb === "redirect") {
    // The registrar's own web redirection of the BARE domain (contract, 20/11/2026): in a stack
    // that keeps the zone at the registrar, the site answers `www` and the bare domain is sent there.
    if (r.zone !== domain) throw new ProviderError(EXIT.ERROR, `A registrar redirects the bare domain: give ${r.zone}, not ${domain}. Nothing was sent.`);
    if (typeof r.module.setRedirection !== "function") throw new ProviderError(EXIT.UNSUPPORTED, `${r.displayName} cannot set the bare domain's redirection through the harness: the person sets it, in its dashboard.`, { procedure: r.module.meta.unsupported?.setRedirection ?? null });
    return { ...head, ...(await r.module.setRedirection(r.zone, { to: opts.to, replace })) };
  }
  throw new ProviderError(EXIT.ERROR, `Not a gesture on a registrar's zone: "${verb}".`);
}

async function main(argv) {
  const { flags, positional } = parseArgs(argv);
  const [verb, domain, ...rest] = positional;
  const needsDomain = () => {
    if (!DOMAIN.test(String(domain ?? ""))) throw new ProviderError(EXIT.ERROR, `Not a domain: "${domain ?? ""}" (lower case, without www. nor https://). Nothing was done.`);
    return domain;
  };
  switch (verb) {
    case "providers":
      // `item`: where each registrar's keys are filed in the vault (the administrator's /start-hypervibe-code files
      // them in the organisation), named by its module only. `itemFields`: the fields of that item,
      // as secret-pipe.mjs --fields takes them (decision 14 of the pass before lot 9), each a
      // secret: a module does not say which one is an identifier, and a secret is the safer.
      return {
        providers: (await shippedProviders()).map(({ provider, meta }) => ({
          provider,
          displayName: meta.displayName ?? provider,
          manual: meta.manual === true,
          item: meta.secret?.item ?? null,
          itemFields: meta.secret?.item ? (meta.secret.fields ? Object.values(meta.secret.fields) : [meta.secret.field]).filter(Boolean).map((f) => `${f}:secret`).join(",") || null : null,
          purchase: meta.purchase ?? null,
        })),
      };
    case "detect":
      return detect(needsDomain());
    case "procedure":
      return procedure(domain, rest[0] ?? null);
    case "check": {
      const r = await openRegistrar({ provider: flags.provider });
      return { provider: r.provider, ...(await r.module.check()) };
    }
    case "name-servers": {
      const r = await moduleOf(needsDomain(), flags);
      return { provider: r.provider, domain, ...(await r.module.nameServers(domain)) };
    }
    case "set-name-servers": {
      const servers = nameServerList(rest);
      const r = await moduleOf(needsDomain(), flags);
      return { provider: r.provider, domain, ...(await r.module.setNameServers(domain, servers)) };
    }
    case "records":
      return zoneGesture("records", needsDomain(), { flags });
    case "put-record": {
      needsDomain();
      let record;
      try {
        record = JSON.parse(await readStdin());
      } catch (e) {
        throw new ProviderError(EXIT.ERROR, `The record to write is a JSON object on the standard input (${e.message}). Nothing was written.`);
      }
      if (flags.purpose !== undefined && !/^[a-z0-9][a-z0-9:-]{0,40}$/.test(String(flags.purpose))) throw new ProviderError(EXIT.ERROR, "--purpose takes one short word (site, verification...). Nothing was written.");
      return zoneGesture("put-record", domain, { flags, record, replace: flags.replace === true, projectDir: flags["project-dir"] ?? process.cwd(), purpose: flags.purpose ?? null });
    }
    case "delete-record": {
      const id = rest[0];
      if (!id) throw new ProviderError(EXIT.ERROR, "Name the record by its identifier (registrar.mjs records shows them). Nothing was deleted.");
      return zoneGesture("delete-record", needsDomain(), { flags, id, projectDir: flags["project-dir"] ?? process.cwd() });
    }
    case "redirect": {
      if (!flags.to) throw new ProviderError(EXIT.ERROR, "Say where the bare domain is sent (--to https://www.<domain>). Nothing was sent.");
      return zoneGesture("redirect", needsDomain(), { flags, to: flags.to, replace: flags.replace === true });
    }
    default:
      throw new ProviderError(EXIT.ERROR, "Usage: registrar.mjs providers | detect <domain> | check --provider <p> | name-servers <domain> | set-name-servers <domain> <ns> <ns> [...] | records <domain> | put-record <domain> [--replace] [--purpose <word>] [--project-dir <d>] | delete-record <domain> <id> [--project-dir <d>] | redirect <domain> --to https://www.<domain> [--replace] | procedure <provider> [<anchor>]");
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

/** What an error carries beside its message, said on the command line for the skill to branch on
 *  (never a key: the modules put none in their errors). */
const EXTRAS = ["procedure", "registrar", "step", "conflicts", "redirection", "removed"];

if (launchedDirectly()) {
  try {
    const out = await main(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify({ ok: true, ...out })}\n`);
  } catch (e) {
    const extras = Object.fromEntries(EXTRAS.filter((k) => e[k] !== undefined).map((k) => [k, e[k]]));
    process.stdout.write(`${JSON.stringify({ ok: false, error: e.message || String(e), ...extras })}\n`);
    process.exitCode = typeof e.code === "number" ? e.code : EXIT.ERROR;
  }
}
