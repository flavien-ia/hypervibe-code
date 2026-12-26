#!/usr/bin/env node
// test-delete-zone.mjs - What a project leaves in its zone, in the routing of its addresses and at its
// email sender (lot 8, decision D2): recorded by identifier when the harness writes it, shown one by
// one by /delete-project, kept by default, deleted only when the person names it.
//
// Until 3.4.12 the inventory read the first 50 zones, the first 100 records of each, and deleted
// every record whose name or value held the project's name, with the rest of the project; a domain
// that served more than the project lost them with it (S34). Now the zone host's facade records what
// it writes, the inventory reads it back by identifier (and guesses, said as such, what an earlier
// version left), and the deletion touches only what is named.
//
// No network, no vault: the zone host is the fake Cloudflare API on the loopback, opened in this
// process with the recette's key; the email sender is a stand-in.
//
//   node tests/test-delete-zone.mjs

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const WORK = mkdtempSync(join(tmpdir(), "hv-delete-zone-"));
process.env.HYPERVIBE_STACK_HOME = join(WORK, "home");
delete process.env.HYPERVIBE_STACK_DNS;
const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const { startFakeCloudflareDns } = await load("../tests/fixtures/fake-cloudflare-dns.mjs");
const dnsFacade = await load("dns/dns.mjs");
const zone = await load("delete-project/_zone.mjs");
const { excludeShared } = await load("delete-project/_shared-exclusion.mjs");
const { ProviderError } = await load("stack/contract.mjs");
const { memoryDns } = await load("../tests/fixtures/dns-memory.mjs");
const regFacade = await load("registrar/registrar.mjs");
const { memoryRegistrar } = await load("../tests/fixtures/registrar-memory.mjs");

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 500)})`}`);
}

const KEY = "jeton-de-recette-zone";
const cf = await startFakeCloudflareDns({
  token: KEY,
  zones: [
    { name: "atelier.fr", records: [{ type: "MX", name: "atelier.fr", content: "mx.ailleurs.net", priority: 10 }, { type: "TXT", name: "atelier.fr", content: "\"v=spf1 include:ailleurs.net ~all\"" }] },
    // An earlier version wrote this one for the project, and recorded nothing.
    { name: "autre.fr", records: [{ type: "CNAME", name: "atelier.autre.fr", content: "cname.vercel-dns.com" }, { type: "A", name: "www.autre.fr", content: "192.0.2.20" }] },
    // A domain under a two-label public suffix (S35).
    { name: "atelier.co.uk" },
  ],
});
// Against its loopback, the module takes the key from this environment, never from the vault.
const env = { ...process.env, HYPERVIBE_CLOUDFLARE_API: cf.url, CLOUDFLARE_API_TOKEN: KEY };

/** A project's folder, its manifest at its root. */
function project(name, resources = []) {
  const dir = join(WORK, name);
  mkdirSync(join(dir, ".hypervibe"), { recursive: true });
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name })}\n`);
  writeFileSync(join(dir, ".hypervibe", "resources.json"), `${JSON.stringify({ version: 1, project: name, resources }, null, 2)}\n`);
  return dir;
}
const opened = (projectDir) => dnsFacade.openDns({ projectDir, credential: () => KEY, env });
const manifestOf = (dir) => JSON.parse(readFileSync(join(dir, ".hypervibe", "resources.json"), "utf8")).resources;
const stored = (name) => [...cf.state.zones.values()].find((z) => z.name === name);

try {
  // ── 1. The facade records what it writes for a project, by identifier ──────────────────────
  const dir = project("atelier", [{ kind: "dns-zone", name: "atelier.fr", addedBy: "add-domain" }]);
  const dns = await opened(dir);
  const z = await dns.module.zoneOf("atelier.fr");
  const site = [{ type: "A", name: "atelier.fr", content: "192.0.2.1" }, { type: "CNAME", name: "www.atelier.fr", content: "cname.vercel-dns.com" }];
  const done = await dns.module.putRecords(z, site);
  const rec = await dnsFacade.recordWritten(dns, z, done.written, { purpose: "site" });
  const entries = manifestOf(dir).filter((r) => r.kind === "dns-record");
  const live = stored("atelier.fr").records;
  check("the records written for a project enter its manifest by their identifier, with their zone, type and purpose", rec.recorded.length === 2 && entries.length === 2 && entries.every((e) => live.some((r) => r.id === e.id && r.name === e.name) && e.zone === "atelier.fr" && e.purpose === "site" && e.addedBy === "dns"), JSON.stringify({ rec, entries }));
  check("... never their value", entries.every((e) => !("content" in e) && !JSON.stringify(e).includes("192.0.2.1")));
  const again = await dnsFacade.recordWritten(dns, z, done.written, { purpose: "site" });
  check("... written again: the same entries, none doubled", again.recorded.length === 2 && manifestOf(dir).filter((r) => r.kind === "dns-record").length === 2);
  const none = await dnsFacade.recordWritten(await opened(join(WORK, "sans-manifeste")), z, done.written);
  check("a project without a manifest records nothing, and says so", none.manifest === "absent" && none.recorded.length === 0);
  const forgotten = await dnsFacade.forgetRecords(dns, [entries[0].id, "inconnu"]);
  check("a record the facade removes leaves the manifest, and only an entry it holds", forgotten.length === 1 && forgotten[0] === entries[0].id && manifestOf(dir).filter((r) => r.kind === "dns-record").length === 1);
  await dnsFacade.recordWritten(dns, z, done.written, { purpose: "site" });

  // The facade's own command line and the email facade record through the same function.
  const facadeSource = readFileSync(join(SCRIPTS, "dns", "dns.mjs"), "utf8");
  const emailSource = readFileSync(join(SCRIPTS, "email", "email.mjs"), "utf8");
  check("put records what it wrote (and, with a --purpose, what was already there with the value asked for) and forgets what it removed; delete-record forgets its entry", /forgetRecords\(dns, \(done\.removed \?\? \[\]\)/.test(facadeSource) && /const aInscrire = flags\.purpose \? \[\.\.\.\(done\.written \?\? \[\]\), \.\.\.\(done\.unchanged \?\? \[\]\)\] : done\.written;/.test(facadeSource) && /recordWritten\(dns, zone, aInscrire, \{ purpose: flags\.purpose/.test(facadeSource) && /forgotten: await forgetRecords\(dns, \[String\(rest\[1\]\)\]\)/.test(facadeSource));
  check("... and the sender's records published in the zone are recorded as the project's, by sender", /recordWritten\(dns, zone, done\.written \?\? \[\], \{ purpose: `email:\$\{e\.provider\}` \}\)/.test(emailSource));

  // ── 2. The inventory: declared by identifier, guessed by name, one zone unreadable ─────────
  cf.state.destinations.set("moi@ailleurs.net", true);
  const route = await dns.module.addForwardingRule(z, { from: "contact@atelier.fr", to: "moi@ailleurs.net" });
  const resources = [...manifestOf(dir), { kind: "email-route", name: "contact@atelier.fr", zone: "atelier.fr", id: route.id }];
  writeFileSync(join(dir, ".hypervibe", "resources.json"), `${JSON.stringify({ version: 1, project: "atelier", resources }, null, 2)}\n`);
  const inv = await zone.zoneSections({ project: "atelier", projectDir: dir, resources, open: () => opened(dir) });
  const declared = inv.dns.records.filter((r) => r.declared);
  const guessed = inv.dns.records.filter((r) => !r.declared);
  check("the records the manifest records are read back by identifier, with their value, said declared", declared.length === 2 && declared.every((r) => r.via === "manifest" && r.recordId && r.content && r.zoneId), JSON.stringify(declared));
  check("what an earlier version left unrecorded is guessed from the name, in every zone, and said as a guess", guessed.length === 1 && guessed[0].name === "atelier.autre.fr" && guessed[0].via === "name" && guessed[0].zoneName === "autre.fr", JSON.stringify(guessed));
  check("... and the domain's own mail records are neither: never in the list", !inv.dns.records.some((r) => r.type === "MX" || (r.type === "TXT" && /spf1/.test(r.content))));
  check("the zone recorded is said, found, and everything is kept unless named", inv.dns.zones.length === 1 && inv.dns.zones[0].found === true && inv.dns.keptUnlessNamed === true && inv.emailRouting.keptUnlessNamed === true);
  check("the routed address the manifest records is found by its rule", inv.emailRouting.rules.some((r) => r.declared && r.address === "contact@atelier.fr" && String(r.id) === String(route.id)));

  cf.state.refuse[`GET /zones/${stored("autre.fr").id}/dns_records`] = { status: 500, code: 1000, message: "panne de recette" };
  const blind = await zone.zoneSections({ project: "atelier", projectDir: dir, resources, open: () => opened(dir) });
  delete cf.state.refuse[`GET /zones/${stored("autre.fr").id}/dns_records`];
  check("a zone whose records could not be read is an error that names it, never \"nothing left\"", /autre\.fr/.test(blind.dns.error ?? ""), blind.dns.error);

  // A key scoped to a few zones (bench of 04/11/2026): the zones it may not read are said, never an
  // error, when the manifest records nothing there; a refusal on a zone it records stays an error.
  const autre = stored("autre.fr").id;
  cf.state.refuse[`GET /zones/${autre}/dns_records`] = { status: 403, code: 10000, message: "Authentication error" };
  cf.state.refuse[`GET /zones/${autre}/email/routing/rules`] = { status: 403, code: 10000, message: "Authentication error" };
  const scoped = await zone.zoneSections({ project: "atelier", projectDir: dir, resources, open: () => opened(dir) });
  check("a zone the key may not read, where the manifest records nothing: said out of reach, no error", !scoped.dns.error && !scoped.emailRouting.error && scoped.dns.outOfReach?.join() === "autre.fr" && /no right to read/.test(scoped.dns.outOfReachNote ?? ""), JSON.stringify({ e: scoped.dns.error, r: scoped.dns.outOfReach }));
  delete cf.state.refuse[`GET /zones/${autre}/dns_records`];
  delete cf.state.refuse[`GET /zones/${autre}/email/routing/rules`];
  const atelierId = stored("atelier.fr").id;
  cf.state.refuse[`GET /zones/${atelierId}/dns_records`] = { status: 403, code: 10000, message: "Authentication error" };
  const ownRefused = await zone.zoneSections({ project: "atelier", projectDir: dir, resources, open: () => opened(dir) });
  delete cf.state.refuse[`GET /zones/${atelierId}/dns_records`];
  check("... the same refusal on the zone the manifest records stays an error that names it", /atelier\.fr/.test(ownRefused.dns.error ?? "") && !(ownRefused.dns.outOfReach ?? []).includes("atelier.fr"), JSON.stringify({ e: ownRefused.dns.error, r: ownRefused.dns.outOfReach }));

  const gone = manifestOf(dir).find((r) => r.kind === "dns-record");
  await dns.module.deleteRecord(z, gone.id);
  const stale = await zone.zoneSections({ project: "atelier", projectDir: dir, resources: manifestOf(dir), open: () => opened(dir) });
  check("a recorded record no longer in its zone is said missing, never listed for deletion", stale.dns.missing?.some((m) => m.id === gone.id) && !stale.dns.records.some((r) => r.recordId === gone.id), JSON.stringify(stale.dns.missing));
  await dnsFacade.recordWritten(dns, z, (await dns.module.putRecords(z, site)).written, { purpose: "site" });

  const closed = await zone.zoneSections({ project: "atelier", projectDir: dir, resources, open: () => { throw Object.assign(new Error("closed"), { code: 2 }); } });
  check("a closed vault is said as such, in both sections", /vault is closed/.test(closed.dns.error ?? "") && /vault is closed/.test(closed.emailRouting.error ?? "") && closed.dns.code === 2);
  const nothing = await zone.zoneSections({ project: "ailleurs", projectDir: dir, resources: [], open: () => { throw Object.assign(new Error("no key"), { code: 7 }); } });
  check("no zone host on the machine, and nothing recorded in a zone: skipped, never an error", nothing.dns.skipped && !nothing.dns.error && nothing.emailRouting.skipped);
  const needed = await zone.zoneSections({ project: "atelier", projectDir: dir, resources, open: () => { throw Object.assign(new Error("no key"), { code: 7 }); } });
  check("... but an error when the manifest records something in a zone", Boolean(needed.dns.error));

  // A record declared shared stays out of the deletion, by its identifier.
  const sharedOne = inv.dns.records.find((r) => r.declared);
  const copy = JSON.parse(JSON.stringify({ dns: inv.dns }));
  const moved = excludeShared(copy, { kind: "dns-record", id: sharedOne.recordId, shared: true });
  check("a record the manifest declares shared leaves the deletion list, found by its identifier", moved === 1 && !copy.dns.records.some((r) => String(r.recordId) === String(sharedOne.recordId)) && copy.dns.excluded.length === 1);

  // S33: the senders' variables come from their modules, never from a list kept for /delete-project.
  const discover = readFileSync(join(SCRIPTS, "delete-project", "discover-resources.mjs"), "utf8");
  const known = JSON.parse(readFileSync(join(SCRIPTS, "..", "templates", "delete-project", "known-env-vars.json"), "utf8")).vars;
  const { shippedProviders } = await load("email/email.mjs");
  const senderVars = (await shippedProviders()).flatMap(({ meta }) => [meta.env?.key, meta.env?.sender, meta.env?.senderName]).filter(Boolean);
  check("the inventory knows each sender's variables from its module (S33: RESEND_FROM_EMAIL, never RESEND_SENDER_EMAIL), the list kept here none of them", /senderVars = \(await senders\(\)\)/.test(discover) && /const knownVars = .*\.\.\.senderVars\];/.test(discover) && senderVars.includes("RESEND_FROM_EMAIL") && !senderVars.some((v) => known.includes(v)) && !known.includes("RESEND_SENDER_EMAIL"), senderVars.join(", "));

  // ── 3. The execution: only what is named ────────────────────────────────────────────────────
  const fresh = await zone.zoneSections({ project: "atelier", projectDir: dir, resources: manifestOf(dir), open: () => opened(dir) });
  const inventory = { project: "atelier", localDir: { exists: true, path: dir }, dns: fresh.dns, emailRouting: fresh.emailRouting, workers: { found: true, keptUnlessNamed: true, workers: [{ id: "atelier-cron" }] } };
  check("an item the inventory does not list is named in words, the run refused", zone.unlistedNamed(inventory, { records: ["inconnu"], zones: ["autre.fr"], routes: [], workers: ["autre-cron"] }).join(" | ") === "record inconnu | zone autre.fr | Worker autre-cron");
  check("... and what it lists passes", zone.unlistedNamed(inventory, { records: [String(fresh.dns.records[0].recordId)], zones: ["atelier.fr"], routes: [String(route.id)], workers: ["atelier-cron"] }).length === 0);

  const sharedZone = await zone.removeNamedRecords(() => { throw new Error("never opened"); }, { zones: [{ name: "commun.fr", found: true, shared: true }], records: [] }, { records: [], zones: ["commun.fr"] });
  check("a zone the manifest declares shared is never deleted, even named", sharedZone.status === "skipped");
  const manifestScript = readFileSync(join(SCRIPTS, "manifest", "manifest.mjs"), "utf8");
  check("the manifest knows the kind the facade records (no \"unknown kind\" warning)", /const KNOWN_KINDS = \[[^\]]*"dns-record"/.test(manifestScript));
  const nothingNamed = await zone.removeNamedRecords(() => { throw new Error("never opened"); }, fresh.dns, { records: [], zones: [] });
  check("nothing named: nothing of the zone is touched, the zone host is not even opened", nothingNamed.status === "skipped" && /kept/.test(nothingNamed.reason));
  const target = fresh.dns.records.find((r) => r.declared && r.type === "A");
  const kept = fresh.dns.records.filter((r) => String(r.recordId) !== String(target.recordId));
  const out = await zone.removeNamedRecords(() => opened(dir), fresh.dns, { records: [String(target.recordId)], zones: [] });
  const after = [...stored("atelier.fr").records, ...stored("autre.fr").records];
  check("a named record is deleted, read back gone, and leaves the manifest", out.status === "deleted" && !after.some((r) => r.id === target.recordId) && !manifestOf(dir).some((r) => r.kind === "dns-record" && r.id === target.recordId), JSON.stringify(out));
  check("... every record not named is still there, the guessed one included", kept.every((k) => after.some((r) => r.id === k.recordId)));
  const routed = await zone.removeNamedRoutes(() => opened(dir), fresh.emailRouting, [String(route.id)]);
  check("a named routed address is removed, read back gone", routed.status === "deleted" && !stored("atelier.fr").routing.rules.some((r) => r.id === route.id), JSON.stringify(routed));
  const wholeZone = await zone.removeNamedRecords(() => opened(dir), fresh.dns, { records: [], zones: ["atelier.fr"] });
  check("a zone is deleted only when named, by its exact name", wholeZone.status === "deleted" && !stored("atelier.fr") && Boolean(stored("autre.fr")), JSON.stringify(wholeZone));

  // The project's own key at its sender: revoked through the facade, by the identifier recorded.
  const asked = [];
  const keys = await zone.revokeOwnKeys({ keys: [{ id: "k1", name: "atelier", provider: "resend", found: true }, { id: "k2", provider: "resend", found: false }] }, { projectDir: dir, open: async ({ provider }) => ({ provider }), revoke: async (e, id) => (asked.push(`${e.provider}:${id}`), { revoked: true }) });
  check("the project's own key is revoked by its identifier, through the email facade; one already gone is not asked again", keys.status === "deleted" && asked.join() === "resend:k1");
  {
    // Bêta 3.5.0 (16/11/2026) : l'inventaire montrait la cle du projet dans son
    // manifeste (email-key, addedBy "email", status "seen-in-scan") et la revocation la refusait,
    // « pas enregistree comme celle du projet ». La vraie facade email, un expediteur de recette.
    const email = await load("email/email.mjs");
    const revoked = [];
    const sender = (projectDir, { fails = false } = {}) => ({
      provider: "resend",
      displayName: "Resend",
      projectDir,
      module: { meta: { projectKey: { level: "restricted" } }, projectKey: async () => ({}), revokeProjectKey: async (id) => { if (fails) throw new Error("Resend a refuse (HTTP 500)"); revoked.push(id); return { revoked: true }; } },
    });
    const KEY = "4f1c2b9e-8d77-4a51-9a0e-1b2c3d4e5f60";
    const home = join(WORK, "projet-orion");
    mkdirSync(join(home, ".git"), { recursive: true });
    mkdirSync(join(home, ".hypervibe"), { recursive: true });
    writeFileSync(join(home, ".hypervibe", "resources.json"), JSON.stringify({ version: 1, resources: [{ kind: "email-key", id: KEY, name: "beta-hv-test", provider: "resend", domain: "beta.exemple.fr", addedBy: "email", addedAt: "2026-11-10" }] }, null, 2));
    const inv = await email.inventory({ projectDir: home, open: async () => ({ ...sender(home), module: { ...sender(home).module, projectKeys: async () => [{ id: KEY, name: "beta-hv-test" }] } }) });
    check("l'inventaire lit la cle comme celle du projet, par son identifiant", inv.keys.length === 1 && inv.keys[0].id === KEY && inv.keys[0].found === true, JSON.stringify(inv));
    // L'execution lit le manifeste depuis un autre dossier (un chemin relatif lu ailleurs, un dossier deplace) :
    const elsewhere = join(WORK, "ailleurs");
    mkdirSync(join(elsewhere, ".git"), { recursive: true });
    const r = await zone.revokeOwnKeys({ keys: inv.keys }, { projectDir: elsewhere, open: async ({ projectDir }) => sender(projectDir), revoke: email.revokeRecordedKey });
    check("... et l'execution la revoque, sur le meme critere que l'inventaire, meme lue depuis un autre dossier", r.status === "deleted" && revoked.join() === KEY && r.stillActive === undefined, JSON.stringify(r));
    const own = await email.revokeRecordedKey(sender(home), KEY);
    check("... depuis le dossier du projet, elle quitte aussi son manifeste", own.revoked === true && own.manifest === "removed" && !readFileSync(join(home, ".hypervibe", "resources.json"), "utf8").includes(KEY), JSON.stringify(own));
    const stranger = await email.revokeRecordedKey(sender(elsewhere), "cle-d-un-autre-projet", { recorded: [{ id: KEY, provider: "resend" }] }).then(() => "revoked", (e) => e.message);
    check("... une cle que ni le manifeste ni l'inventaire ne disent du projet reste refusee", /is not one the project's manifest records/.test(stranger), stranger);
    const otherSender = await email.revokeRecordedKey(sender(elsewhere), KEY, { recorded: [{ id: KEY, provider: "brevo" }] }).then(() => "revoked", (e) => e.message);
    check("... et celle d'un autre expediteur aussi", /is not one the project's manifest records/.test(otherSender), otherSender);
    const failing = await zone.revokeOwnKeys({ keys: inv.keys }, { projectDir: elsewhere, open: async ({ projectDir }) => sender(projectDir, { fails: true }), revoke: email.revokeRecordedKey });
    check("une revocation qui echoue est dite en tete : une cle encore ACTIVE, nommee", failing.status === "failed" && failing.stillActive?.length === 1 && failing.stillActive[0].id === KEY && failing.stillActive[0].certain === true && /STILL ACTIVE/.test(failing.results[0].error ?? ""), JSON.stringify(failing));
  }
  const noKey = await zone.revokeOwnKeys({ keys: [] }, { projectDir: dir, open: async () => { throw new Error("never opened"); } });
  check("... no key of its own: nothing asked", noKey.status === "skipped");
  const email = await zone.emailSection({ projectDir: dir, resources: [{ kind: "email-domain", name: "atelier.fr" }], read: async () => ({ manifest: "read", domains: [{ name: "atelier.fr", provider: "resend", found: true, status: "verified" }], keys: [{ id: "k1", provider: "resend", found: null, reason: "panne" }] }) });
  check("the sending domain is shown, and a key that could not be read is an error, never \"no key\"", email.domains[0].found === true && /panne/.test(email.error ?? ""));

  // execute-deletions.mjs, run for real: with "all", nothing of the DNS, of the routing nor of the
  // Workers goes, and nothing asks for a key; a named item the inventory does not list is refused.
  const run = (inv, args) =>
    new Promise((done) => {
      const file = join(WORK, `inventaire-${Math.random().toString(36).slice(2)}.json`);
      writeFileSync(file, JSON.stringify(inv));
      const home = mkdtempSync(join(WORK, "maison-"));
      const p = spawn(process.execPath, [join(SCRIPTS, "delete-project", "execute-deletions.mjs"), "--inventory", file, "--confirm", "atelier", ...args], { env: { ...process.env, HOME: home, USERPROFILE: home }, windowsHide: true });
      let stdout = "";
      let stderr = "";
      p.stdout.on("data", (d) => (stdout += d));
      p.stderr.on("data", (d) => (stderr += d));
      p.on("close", (code) => {
        let report = null;
        try {
          report = JSON.parse(stdout);
        } catch {
          // said by the checks
        }
        done({ code, report, stderr });
      });
    });
  const base = { ...inventory, host: { found: false }, dns: fresh.dns, emailRouting: fresh.emailRouting };
  const all = await run(base, ["--scope", JSON.stringify(["all"])]);
  check("\"all\": the DNS, the routed addresses and the Workers stay out of the scope (nothing named), nothing fails", all.code === 0 && ["dns", "email-routing", "workers"].every((c) => all.report?.skipped?.[c]?.reason === "kept: nothing named") && !Object.keys(all.report?.deleted ?? {}).length && !Object.keys(all.report?.failed ?? {}).length, all.stderr || JSON.stringify(all.report));
  const refused = await run(base, ["--scope", JSON.stringify(["all"]), "--dns-records", "inconnu"]);
  check("a record the inventory does not list is refused before anything is deleted", refused.code === 7 && /record inconnu/.test(refused.stderr), refused.stderr);

  // ── 3 bis. The catch-all, and what could not be read (final review, 20/10/2026, 6.15, 6.30) ─────
  {
    // The catch-all has no rule: recorded as such (catchAll=true), read on its own entry.
    const dir2 = project("boutique", [{ kind: "email-route", name: "*@autre.fr", zone: "autre.fr", catchAll: "true", addedBy: "new-email-address" }]);
    const dns2 = await opened(dir2);
    const za = await dns2.module.zoneOf("autre.fr");
    await dns2.module.catchAll(za, { to: "moi@ailleurs.net" });
    const inv2 = await zone.zoneSections({ project: "boutique", projectDir: dir2, resources: manifestOf(dir2), open: () => opened(dir2) });
    const ca = inv2.emailRouting.rules.find((r) => r.catchAll);
    check("the catch-all the manifest records is read on its own entry, listed with where it forwards, under a name to give (6.15)", ca?.id === "catch-all:autre.fr" && ca.to === "moi@ailleurs.net" && ca.declared === true && !(inv2.emailRouting.missing ?? []).length, JSON.stringify(inv2.emailRouting));
    check("... named, it is listed: the run is not refused", zone.unlistedNamed({ emailRouting: inv2.emailRouting }, { routes: [String(ca?.id)] }).length === 0);
    const off = await zone.removeNamedRoutes(() => opened(dir2), inv2.emailRouting, [String(ca?.id)]);
    check("... and turned off on its own entry, read back off", off.status === "deleted" && (await dns2.module.forwarding(za)).catchAll === null, JSON.stringify(off));
    const after2 = await zone.zoneSections({ project: "boutique", projectDir: dir2, resources: manifestOf(dir2), open: () => opened(dir2) });
    check("... once off, said missing (the manifest records it, the zone no longer does), nothing listed", !after2.emailRouting.rules.some((r) => r.catchAll) && (after2.emailRouting.missing ?? []).some((m) => m.name === "*@autre.fr"), JSON.stringify(after2.emailRouting));
    cf.state.catchAllRefused = true;
    const blind2 = await zone.zoneSections({ project: "boutique", projectDir: dir2, resources: manifestOf(dir2), open: () => opened(dir2) });
    cf.state.catchAllRefused = false;
    check("... a catch-all that could not be read: a scan that could not run, naming it, never gone", /\*@autre\.fr/.test(blind2.emailRouting.error ?? "") && !(blind2.emailRouting.missing ?? []).length, JSON.stringify(blind2.emailRouting));

    // The zone host's key is read at the module's first call, never at the opening (6.30): a module
    // that reads the key it is handed (the one in memory; against the loopback, the fake Cloudflare
    // takes the recette's key from the environment).
    const mem = memoryDns({ zones: [{ name: "memoire.fr" }] });
    const noKey = () => dnsFacade.openDns({ projectDir: dir2, module: mem.module, credential: () => { throw new ProviderError(7, "No zone host key on this machine."); } });
    const skipped = await zone.zoneSections({ project: "ailleurs", projectDir: join(WORK, "sans-manifeste"), resources: [], open: noKey });
    check("no zone host key on this machine, met at the first call, nothing recorded in a zone: the section skipped, never an error (6.30)", Boolean(skipped.dns.skipped) && !skipped.dns.error && Boolean(skipped.emailRouting.skipped), JSON.stringify(skipped));
    const closedKey = () => dnsFacade.openDns({ projectDir: dir2, module: mem.module, credential: () => { throw new ProviderError(2, "The vault is closed."); } });
    const closed2 = await zone.zoneSections({ project: "boutique", projectDir: dir2, resources: manifestOf(dir2), open: closedKey });
    check("... a vault closed at that first call: said closed, its code kept in both sections (6.30)", closed2.dns.code === 2 && /vault is closed/.test(closed2.dns.error ?? "") && closed2.emailRouting.code === 2, JSON.stringify(closed2.dns));
    const unreadKey = await zone.revokeOwnKeys({ keys: [{ id: "k9", name: "boutique", provider: "resend", found: null, reason: "panne" }] }, { projectDir: dir2, open: async () => { throw new Error("sender unreachable"); } });
    check("a key that could not be read at its sender, and whose deletion by its id fails too: never \"no key\", a failure that says to revoke it by hand (6.30), filed as failed and named as maybe still active", unreadKey.status === "failed" && unreadKey.stillActive?.[0]?.certain === false && unreadKey.results[0]?.status === "failed" && /revoke it by hand/.test(unreadKey.results[0]?.error ?? "") && /deletion by its id failed too/.test(unreadKey.results[0]?.error ?? ""), JSON.stringify(unreadKey));
    const tried = [];
    const unreadGone = await zone.revokeOwnKeys({ keys: [{ id: "k9", name: "boutique", provider: "brevo", found: null, reason: "Brevo did not answer (timeout, 3 tries)." }] }, { projectDir: dir2, open: async ({ provider }) => ({ provider }), revoke: async (e, id, { recorded }) => (tried.push({ at: e.provider, id, recorded: recorded.map((k) => k.id) }), { revoked: true }) });
    check("... and a key not read at the inventory is still deleted by its id, as the project's, and read back gone: no key left active for a list that did not answer (22/11/2026)", unreadGone.status === "deleted" && !unreadGone.stillActive && unreadGone.results[0]?.status === "deleted" && /did not answer/.test(unreadGone.results[0]?.unreadAtInventory ?? "") && JSON.stringify(tried) === JSON.stringify([{ at: "brevo", id: "k9", recorded: ["k9"] }]), JSON.stringify({ unreadGone, tried }));
    const closedSender = await zone.emailSection({ projectDir: dir2, resources: [{ kind: "email-key", id: "k9" }], read: async () => ({ manifest: "read", domains: [], keys: [{ id: "k9", provider: "resend", found: null, reason: "The vault is closed.", code: 2 }] }) });
    check("... a sender read behind a closed vault: said closed, its code kept (6.30)", closedSender.code === 2 && /vault is closed/.test(closedSender.error ?? ""), JSON.stringify(closedSender));
    const { inventory: emailInventory } = await load("email/email.mjs");
    writeFileSync(join(dir2, ".hypervibe", "resources.json"), `${JSON.stringify({ version: 1, project: "boutique", resources: [{ kind: "email-domain", name: "boutique.fr", provider: "resend" }, { kind: "email-key", id: "k9", provider: "resend" }] }, null, 2)}\n`);
    const shut = await emailInventory({ projectDir: dir2, open: async () => ({ module: { domain: async () => { throw new ProviderError(2, "The vault is closed."); }, projectKeys: async () => { throw new ProviderError(3, "The vault session expired."); } } }) });
    check("... the email inventory keeps the code of a read that failed (6.30)", shut.domains[0]?.code === 2 && shut.keys[0]?.code === 3, JSON.stringify(shut));

    // A record a registrar wrote for the project (D3) is read and removed at that registrar (6.34).
    const regM = memoryRegistrar({ domains: { "registre.fr": { records: [{ id: "r1", type: "CNAME", name: "app.registre.fr", content: "host.test" }] } } });
    const reg = (verb, domain, opts = {}) => regFacade.zoneGesture(verb, domain, { ...opts, open: async () => regFacade.openRegistrar({ module: regM.module, credential: () => ({ key: "k" }) }) });
    const dir3 = project("vitrine", [{ kind: "dns-record", name: "app.registre.fr", id: "r1", zone: "registre.fr", type: "CNAME", at: "registrar:memory", purpose: "site" }]);
    const inv3 = await zone.zoneSections({ project: "vitrine", projectDir: dir3, resources: manifestOf(dir3), open: () => opened(dir3), registrar: reg });
    const atReg = inv3.dns.records.find((r) => r.at === "registrar:memory");
    check("a record a registrar wrote for the project is read at that registrar, never looked for at the zone host, and listed (6.34)", atReg?.recordId === "r1" && atReg.declared === true && atReg.content === "host.test" && !(inv3.dns.missing ?? []).length, JSON.stringify(inv3.dns));
    check("... named, it is listed: the run is not refused", zone.unlistedNamed({ dns: inv3.dns }, { records: ["r1"] }).length === 0);
    const out3 = await zone.removeNamedRecords(() => opened(dir3), inv3.dns, { records: ["r1"], registrar: reg });
    check("... and removed at that registrar, its entry gone from the manifest", out3.status === "deleted" && regM.domain("registre.fr").records.length === 0 && !manifestOf(dir3).some((r) => r.id === "r1"), JSON.stringify(out3));

    // C2 of the corrections (21/10/2026): on a machine without the zone host's key, the record a
    // registrar wrote is still read, listed, and removed at that registrar: D3 serves precisely
    // whoever keeps the domain's DNS at its registrar. The zone host is never opened for it.
    const regM2 = memoryRegistrar({ domains: { "registre.fr": { records: [{ id: "r2", type: "CNAME", name: "app.registre.fr", content: "host.test" }] } } });
    const reg2 = (verb, domain, opts = {}) => regFacade.zoneGesture(verb, domain, { ...opts, open: async () => regFacade.openRegistrar({ module: regM2.module, credential: () => ({ key: "k" }) }) });
    const dir4 = project("vitrine", [{ kind: "dns-record", name: "app.registre.fr", id: "r2", zone: "registre.fr", type: "CNAME", at: "registrar:memory", purpose: "site" }]);
    const noHost = () => dnsFacade.openDns({ projectDir: dir4, module: mem.module, credential: () => { throw new ProviderError(7, "No zone host key on this machine."); } });
    const inv4 = await zone.zoneSections({ project: "vitrine", projectDir: dir4, resources: manifestOf(dir4), open: noHost, registrar: reg2 });
    const atReg4 = inv4.dns.records?.find((r) => r.at === "registrar:memory");
    check("no zone host key on this machine: the record a registrar wrote is read and listed all the same, never a section skipped nor an error (C2)", atReg4?.recordId === "r2" && !inv4.dns.skipped && !inv4.dns.error && /only what a registrar holds/.test(inv4.dns.note ?? "") && zone.unlistedNamed({ dns: inv4.dns }, { records: ["r2"] }).length === 0, JSON.stringify(inv4.dns));
    let hostOpened = false;
    const out4 = await zone.removeNamedRecords(() => { hostOpened = true; throw new ProviderError(7, "No zone host key on this machine."); }, inv4.dns, { records: ["r2"], registrar: reg2, projectDir: dir4 });
    check("... and removed at that registrar, the zone host never opened for it, its entry gone from the manifest (C2)", out4.status === "deleted" && !hostOpened && regM2.domain("registre.fr").records.length === 0 && !manifestOf(dir4).some((r) => r.id === "r2"), JSON.stringify(out4));
    const closedHost = await zone.zoneSections({ project: "vitrine", projectDir: dir3, resources: [{ kind: "dns-record", name: "app.registre.fr", id: "r1", zone: "registre.fr", type: "CNAME", at: "registrar:memory" }, { kind: "dns-zone", name: "memoire.fr" }], open: () => { throw Object.assign(new Error("closed"), { code: 2 }); }, registrar: reg });
    check("... a zone host behind a closed vault keeps its code, and what a registrar holds is still read (C2)", closedHost.dns.code === 2 && /vault is closed/.test(closedHost.dns.error ?? "") && Array.isArray(closedHost.dns.records), JSON.stringify(closedHost.dns));
  }

  // ── 4. The backup keeps the zone; adopting a manifest reads the zone, never two labels (5f) ──────
  const snapshotSource = readFileSync(join(SCRIPTS, "save-project", "build-snapshot.mjs"), "utf8");
  check("/save-project keeps the zone the manifest records through the same facade, and opens nothing for a project that records none", /import \{ inventory as zoneInventory, openDns, snapshot as zoneSnapshot \} from "\.\.\/dns\/dns\.mjs"/.test(snapshotSource) && /r\.kind === "dns-zone" \|\| r\.kind === "email-route"/.test(snapshotSource) && /if \(declared\.length\) \{/.test(snapshotSource) && /dns-\$\{z\.name\}\.json/.test(snapshotSource) && /captured\.dnsUnread = /.test(snapshotSource));
  check("... and keeps the domain's catch-all marked as such among the routed addresses it saves (final review, 6.15)", /recorded\.routes\.map\(\(\{ address, zone, to, enabled, found, catchAll \}\) => \(\{[^\n]*\.\.\.\(catchAll \? \{ catchAll: true \} : \{\}\) \}\)\)/.test(snapshotSource));
  // manifest.mjs adopt as a process, its home a folder of the recette: no vault is ever asked (the
  // zone host's module takes the recette's key from the environment, against its loopback).
  const adopt = (url) =>
    new Promise((done) => {
      const d = mkdtempSync(join(WORK, "adoption-"));
      const home = mkdtempSync(join(WORK, "maison-"));
      writeFileSync(join(d, ".env"), `NEXT_PUBLIC_APP_URL=${url}\n`);
      const p = spawn(process.execPath, [join(SCRIPTS, "manifest", "manifest.mjs"), "adopt", "--project-dir", d], { env: { ...env, HOME: home, USERPROFILE: home }, windowsHide: true });
      let out = "";
      p.stdout.on("data", (x) => (out += x));
      p.on("close", () => {
        try {
          done(JSON.parse(out));
        } catch {
          done({ raw: out });
        }
      });
    });
  const uk = await adopt("https://www.atelier.co.uk");
  const zoneFound = (uk.found ?? []).find((f) => f.resource.kind === "dns-zone");
  check("adopting a manifest names the zone the zone host serves the address from, never the last two labels (S35: www.atelier.co.uk is atelier.co.uk, not co.uk)", zoneFound?.resource.name === "atelier.co.uk" && Boolean(zoneFound.resource.id), JSON.stringify(uk));
  const elsewhere = await adopt("https://www.ailleurs.example");
  check("... and a name no zone of the account serves records nothing, said with its reason", !(elsewhere.found ?? []).some((f) => f.resource.kind === "dns-zone") && Boolean(elsewhere.notRecorded?.some((n) => n.kind === "dns-zone" && /no zone/.test(n.reason))), JSON.stringify(elsewhere));
  // A site under a zone that serves the whole domain (D3): that zone is never the project's (6.25).
  const sub = await adopt("https://app.atelier.co.uk");
  check("... a site at a name under a zone (app.<domain>) never records that zone, which serves the whole domain and its mail: said with its reason (6.25)", !(sub.found ?? []).some((f) => f.resource.kind === "dns-zone") && Boolean(sub.notRecorded?.some((n) => n.kind === "dns-zone" && /a name under the zone atelier\.co\.uk/.test(n.reason))), JSON.stringify(sub));
} finally {
  await cf.close();
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks`);
process.exitCode = failures ? 1 : 0;
