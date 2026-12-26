#!/usr/bin/env node
// test-dns-registrar.mjs - The dns module of a stack WITHOUT a zone host (decision of the author,
// 20/11/2026): a domain's zone stays at its registrar, and the dns facade has the registrar's own
// module read and write it.
//
// Held here, against a registrar in memory (fixtures/registrar-memory.mjs) and stand-ins for the
// web, without a network, a vault or a provider:
//   - the module conforms to the dns contract, delegates, and holds no key, account, nameserver nor
//     price of its own; the European preset names it, and no longer the default stack's zone host;
//   - a zone is found at the domain's registrar, never created, and nothing switches;
//   - the records a site and its sending need (a CNAME for www, TXT and CNAME of the email service,
//     the host's verification) are written through the registrar's module, read back, and a list
//     that holds a type it does not write is refused before the first record is sent;
//   - a CNAME at the bare domain is refused with what to do instead (the site on www);
//   - a registrar the harness does not drive, or whose nameservers are elsewhere, is said as such:
//     by hand with the list, never a record written where it would answer nothing;
//   - what has no equivalent without a zone host (routed addresses, zones, AI robots) answers "not
//     supported" with its section, through the facade;
//   - the bare domain's redirection to www is checked on the web, without a key.
// The same file in the three harnesses.
//
//   node --import ./tests/_no-real-vault.mjs tests/test-dns-registrar.mjs

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const { EXIT, assertModule, sectionOf, prepareProblems } = await load("stack/contract.mjs");
const C = await load("dns/contract.mjs");
const facade = await load("dns/dns.mjs");
const mod = await load("dns/providers/registrar/index.mjs");
// The stacks a person picks whole live in a person's harness only: an organisation's has none.
const PRESETS = existsSync(join(SCRIPTS, "stack", "preset.mjs")) ? (await load("stack/preset.mjs")).PRESETS : null;
const { memoryRegistrar } = await load("../tests/fixtures/registrar-memory.mjs");

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 500)})`}`);
}
const rejects = (p) => Promise.resolve().then(() => p).then(() => null, (e) => e);

/** A registrar facade in memory: what registration data says of each domain, and the module opened. */
function world({ registrar = memoryRegistrar({ domains: { "monsite.fr": {} } }), registered = { "monsite.fr": "memory" }, name = "Registraire en mémoire" } = {}) {
  const asked = [];
  const reg = {
    async detect(domain) {
      asked.push(domain);
      const apex = Object.keys(registered).find((d) => domain === d || domain.endsWith(`.${d}`));
      if (!apex) throw Object.assign(new Error(`No registry answered for ${domain}`), { code: EXIT.NOT_FOUND });
      return { domain, registered: apex, registrar: { name, ianaId: 9999 }, provider: registered[apex] };
    },
    async openRegistrar({ provider }) {
      if (provider !== "memory") throw Object.assign(new Error(`no module ${provider}`), { code: EXIT.NOT_CONFIGURED });
      return { provider: "memory", displayName: registrar.module.meta.displayName, module: registrar.module };
    },
  };
  mod.configure({ registrar: reg });
  return { registrar, asked, reg };
}
const SITE = [
  { type: "CNAME", name: "www.monsite.fr", content: "site-abc.functions.fnc.fr-par.scw.cloud" },
  { type: "TXT", name: "_scw-challenge.www.monsite.fr", content: "verification=abc123" },
];
const MAIL = [
  { type: "TXT", name: "monsite.fr", content: "brevo-code:1234abcd" },
  { type: "CNAME", name: "brevo1._domainkey.monsite.fr", content: "b1.monsite-fr.dkim.brevo.com" },
  { type: "CNAME", name: "brevo2._domainkey.monsite.fr", content: "b2.monsite-fr.dkim.brevo.com" },
  { type: "TXT", name: "_dmarc.monsite.fr", content: "v=DMARC1; p=none" },
];

// ── 1. The module ────────────────────────────────────────────────────────────
console.log("── Le module : il délègue, et n'a rien à lui ──");
{
  const problems = assertModule(mod, C.MANAGEMENT);
  check("le module est conforme au contrat dns", problems.length === 0, problems.join("; "));
  check("il délègue au registrar du domaine : ni clé, ni compte, ni serveur de noms, ni prix à lui", mod.meta.delegates === "registrar" && mod.meta.secret === null && mod.meta.costs === null && mod.meta.keyRights.length === 0 && mod.meta.servesZones.length === 0 && mod.meta.guard.length === 0 && mod.meta.drift.length === 0);
  check("un domaine nu ne peut pas y pointer vers un nom, et le site y vit sur www", mod.meta.apexCname === "unsupported" && mod.meta.siteName === "www");
  if (PRESETS) {
    check("la pile européenne le nomme, et plus l'hôte de zone de la pile par défaut ; la pile par défaut n'a pas bougé", PRESETS.euro.modules.dns === "registrar" && PRESETS.perf.modules.dns === "cloudflare");
    check("... et son libellé dit ce que ça change : le DNS reste au registrar, le site sur www, pas d'adresses routées", /stays where it is, at its registrar/.test(PRESETS.euro.about) && /www\.<your domain>/.test(PRESETS.euro.about) && /Not included: addresses at your domain routed to a mailbox/.test(PRESETS.euro.about) && !/default stack's zone host/.test(PRESETS.euro.about));
  }
  const status = await mod.status();
  const needs = await mod.requirements();
  check("rien à connecter au /start-hypervibe-code : aucun secret demandé, un statut prêt, et la phrase qui dit quand la clé du registrar est demandée", status.signedIn === true && status.delegates === "registrar" && status.missing.length === 0 && needs.secrets.length === 0 && /asked when the domain is connected/.test(needs.note));
  const sub = await mod.subprocessor();
  check("aucune entrée au registre de confidentialité : il ne relaie le courrier de personne", sub.key === null && sub.entry === null);
  const rules = (await mod.rules()).lines.join("\n");
  check("ses lignes pour le CLAUDE.md d'un projet : le site sur www, jamais de CNAME sur le domaine nu, pas de routage d'adresses", /answers `www\.<domain>`/.test(rules) && /Never write a CNAME at the bare domain/.test(rules) && /No routing of addresses/.test(rules));
  const header = readFileSync(join(SCRIPTS, "dns", "contract.mjs"), "utf8");
  check("le contrat dns dit la décision dans son en-tête, datée, et ce qu'est un module qui délègue", /Amended on 20\/11\/2026 by a decision of the author/.test(header) && /meta\.delegates/.test(header) && /"apex-redirect example\.fr"/.test(header));
}

// ── 2. The zone, where it is ─────────────────────────────────────────────────
console.log("\n── La zone reste où elle est ──");
{
  const w = world();
  const zone = await mod.zoneOf("www.monsite.fr");
  check("la zone d'un nom est celle de son domaine, chez son registrar, ses serveurs de noms lus", zone.id === "memory:monsite.fr" && zone.name === "monsite.fr" && zone.status === "active" && zone.account === "memory" && zone.nameServers.length === 2, JSON.stringify(zone));
  const made = await mod.createZone("monsite.fr");
  check("créer la zone : trouvée, jamais créée, et rien n'a bougé au registrar (aucun serveur de noms changé)", made.created === false && made.zone.id === zone.id && !w.registrar.calls.includes("setNameServers"));
  check("... un sous-domaine n'a pas de zone à lui", (await rejects(mod.createZone("app.monsite.fr")))?.code === EXIT.ERROR);
  check("un compte : aucun à deviner, chaque domaine est chez son registrar", (await mod.account()).id === "registrar");
}

// ── 3. The records of a site and of its sending ──────────────────────────────
console.log("\n── Les enregistrements du site et de l'envoi ──");
{
  const w = world();
  const zone = await mod.zoneOf("monsite.fr");
  const done = await mod.putRecords(zone, [...SITE, ...MAIL]);
  const held = w.registrar.domain("monsite.fr").records;
  check("le CNAME de www, la vérification de l'hébergeur et les quatre enregistrements du service d'e-mail sont écrits par le module du registrar, un par un", done.written.length === 6 && held.length === 6 && w.registrar.calls.filter((c) => c === "putRecord").length === 6, JSON.stringify(done.written.map((r) => r.name)));
  check("... chacun revient avec son identifiant, pour le manifeste du projet", done.written.every((r) => typeof r.id === "string" && r.id));
  const again = await mod.putRecords(zone, [...SITE, ...MAIL]);
  check("... écrits une seconde fois : inchangés, rien n'est renvoyé", again.written.length === 0 && again.unchanged.length === 6 && w.registrar.calls.filter((c) => c === "putRecord").length === 6);
  const read = await mod.records(zone, {});
  check("... et se relisent par la façade du DNS", read.length === 6 && read.some((r) => r.type === "CNAME" && r.name === "www.monsite.fr"));
  const gone = await mod.deleteRecord(zone, done.written[0].id);
  check("un enregistrement se retire par son identifiant", gone.deleted === true && w.registrar.domain("monsite.fr").records.length === 5);
}
{
  const w = world({ registrar: memoryRegistrar({ domains: { "monsite.fr": { records: [{ id: "r0", type: "A", name: "www.monsite.fr", content: "203.0.113.9" }] } } }) });
  const zone = await mod.zoneOf("monsite.fr");
  // The verification first, the name that conflicts after: the whole plan is judged before the
  // first record is sent, or the verification would be written before the refusal.
  const e = await rejects(mod.putRecords(zone, [SITE[1], SITE[0]]));
  check("une adresse répond déjà à www : refusé en la nommant, AUCUN enregistrement écrit (pas même la vérification, placée avant dans la liste)", e?.code === EXIT.ERROR && e.conflicts?.[0]?.id === "r0" && !w.registrar.calls.includes("putRecord"), e?.message);
  const done = await mod.putRecords(zone, SITE, { replace: true });
  check("... avec replace : l'ancienne adresse part, le site est écrit", done.written.length === 2 && done.removed.some((r) => r.id === "r0") && !w.registrar.domain("monsite.fr").records.some((r) => r.id === "r0"));
}
{
  const w = world({ registrar: memoryRegistrar({ domains: { "monsite.fr": { records: [{ id: "s1", type: "TXT", name: "monsite.fr", content: "v=spf1 include:mx.ovh.com ~all" }] } } }) });
  const zone = await mod.zoneOf("monsite.fr");
  const e = await rejects(mod.putRecords(zone, [...SITE, { type: "TXT", name: "monsite.fr", content: "v=spf1 include:spf.brevo.com ~all" }]));
  check("un second SPF à côté du premier : refusé en le nommant, et rien d'autre de la liste n'est écrit (règle 6)", e?.code === EXIT.ERROR && /already holds a policy/.test(e.message) && !w.registrar.calls.includes("putRecord"), e?.message);
}
{
  const w = world();
  const zone = await mod.zoneOf("monsite.fr");
  const e = await rejects(mod.putRecords(zone, [...SITE, { type: "MX", name: "monsite.fr", content: "mx.exemple.net", priority: 10 }]));
  check("une liste qui porte un type que le module du registrar n'écrit pas (un MX) : refusée AVANT le premier envoi, à la main, avec la liste à recopier", e?.code === EXIT.UNSUPPORTED && e.byHand === true && e.records?.length === 1 && e.records[0].type === "MX" && e.records[0].priority === 10 && typeof e.procedure === "string" && !w.registrar.calls.includes("putRecord"), e?.message);
  const apex = await rejects(mod.putRecords(zone, [{ type: "CNAME", name: "monsite.fr", content: "site-abc.functions.fnc.fr-par.scw.cloud" }]));
  check("un CNAME sur le domaine nu : refusé (un registrar ne sait pas le servir), avec la section qui dit quoi faire à la place (le site sur www)", apex?.code === EXIT.UNSUPPORTED && /#bare-domain$/.test(apex.procedure ?? "") && /www\.monsite\.fr/.test(apex.message) && !w.registrar.calls.includes("putRecord"), apex?.message);
  const foreign = await rejects(mod.putRecords(zone, [{ type: "CNAME", name: "www.autre-domaine.fr", content: "x.exemple.net" }]));
  check("un nom d'un autre domaine : refusé, rien d'écrit", foreign?.code === EXIT.ERROR && !w.registrar.calls.includes("putRecord"));
}

// ── 4. What cannot be driven is said, with the list ──────────────────────────
console.log("\n── Ce qui ne se pilote pas se dit ──");
{
  world({ registered: { "monsite.fr": null }, name: "Un registraire sans module" });
  const e = await rejects(mod.zoneOf("monsite.fr"));
  check("un registrar pour lequel le harnais n'a pas de module : à la main (6), en le nommant, avec la section", e?.code === EXIT.UNSUPPORTED && e.byHand === true && /Un registraire sans module/.test(e.message) && /#by-hand$/.test(e.procedure ?? "") && e.apex === "monsite.fr", e?.message);
}
{
  world({ registrar: memoryRegistrar({ domains: { "monsite.fr": {} }, servesZone: false }) });
  const e = await rejects(mod.zoneOf("monsite.fr"));
  check("un registrar dont le module n'écrit pas dans sa zone : à la main (6), avec la procédure de ce registrar", e?.code === EXIT.UNSUPPORTED && e.byHand === true && typeof e.procedure === "string" && e.procedure.length > 0, e?.message);
}
{
  world({ registrar: memoryRegistrar({ domains: { "monsite.fr": { nameServers: ["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"], own: false } } }) });
  const e = await rejects(mod.zoneOf("monsite.fr"));
  check("des serveurs de noms qui ne sont pas ceux du registrar : refusé, un enregistrement écrit là ne répondrait rien", e?.code === EXIT.ERROR && /#served-elsewhere$/.test(e.procedure ?? "") && /ada\.ns\.cloudflare\.com/.test(e.message), e?.message);
}
{
  world({ registrar: memoryRegistrar({ domains: { "monsite.fr": {} }, refuse: true }) });
  const e = await rejects(mod.zoneOf("monsite.fr"));
  check("des clés que le registrar refuse : une erreur dite, jamais « pas de zone » (règle 1)", e?.code === EXIT.ERROR && /refused the keys/.test(e.message));
  world({ registered: {} });
  const unknown = await rejects(mod.zoneOf("inconnu.de"));
  check("un domaine dont l'extension ne publie pas ses données d'enregistrement : absent dit comme tel, jamais deviné", unknown?.code === EXIT.NOT_FOUND);
}

// ── 5. Through the facade ────────────────────────────────────────────────────
console.log("\n── Par la façade ──");
{
  const w = world();
  // The facade configures the module it opens: the registrar in memory is handed again after.
  const dns = await facade.openDns({ projectDir: HERE, module: mod, env: {} });
  mod.configure({ registrar: w.reg });
  check("la façade ouvre un module sans clé à lui, sans rien lire au coffre", dns.provider === "registrar" && dns.credential() === null);
  for (const [verb, anchor] of [["forwarding", "mail"], ["addForwardingRule", "mail"], ["catchAll", "mail"], ["zones", "zones"], ["deleteZone", "zones"], ["aiCrawlers", "ai-crawlers"]]) {
    check(`${verb} : non pris en charge, avec la section qui dit quoi faire (#${anchor})`, typeof mod[verb] !== "function" && new RegExp(`#${anchor}$`).test(mod.meta.unsupported[verb] ?? ""));
  }
  const sheet = readFileSync(join(SCRIPTS, "dns", "providers", "registrar", "SETUP.md"), "utf8");
  const anchors = [...new Set(Object.values(mod.meta.unsupported).map((p) => p.split("#")[1]))];
  check("... et chaque section nommée existe dans sa fiche, ainsi que celles des refus (domaine nu, à la main, zone servie ailleurs)", [...anchors, "bare-domain", "by-hand", "served-elsewhere"].every((a) => sheet.includes(`{#${a}}`)), anchors.join(", "));
  check("la fiche ouvre par « à préparer » (compte, paiement, coût, durée) et dit que rien ne bouge ni ne coûte", prepareProblems(sheet).length === 0 && /nothing beyond the domain itself/.test(sectionOf(sheet, "prepare")) && /No routing of addresses/.test(sheet), prepareProblems(sheet).join("; "));
  check("... le routage d'adresses est dit tôt et en clair : une boîte chez un fournisseur de mail, ses MX à la main", /Say it at once, never after three steps/.test(sectionOf(sheet, "mail")) && /a registrar's module does not write an `MX`/.test(sectionOf(sheet, "mail")));
  check("... et elle note où un hôte de zone européen se brancherait, sans l'écrire", /Where a European zone host would plug in/.test(sheet) && /Not written/.test(sheet));
  const cut = readFileSync(join(SCRIPTS, "dns", "dns.mjs"), "utf8");
  check("la façade ne lit une clé au coffre que pour un module qui en a une", /mod\.meta\.secret \? credentials\.managementCredential\(mod\.meta\.secret\) : \(\) => null/.test(cut));
}

// ── 6. The bare domain's redirection, read on the web ────────────────────────
console.log("\n── La redirection du domaine nu, lue sur le web ──");
{
  const web = (answers) => async (url) => {
    const a = answers[new URL(url).protocol];
    if (a instanceof Error) throw a;
    return { status: a.status, headers: { get: (h) => (h.toLowerCase() === "location" ? a.location ?? null : null) } };
  };
  let r = await facade.apexRedirect("monsite.fr", { fetchImpl: web({ "http:": { status: 301, location: "https://www.monsite.fr/" }, "https:": { status: 301, location: "https://www.monsite.fr/" } }) });
  check("le domaine nu renvoie vers https://www : redirigé, permanent, en http comme en https", r.redirects === true && r.permanent === true && r.https === true && r.to === "https://www.monsite.fr/" && r.wanted === "https://www.monsite.fr/", JSON.stringify(r));
  r = await facade.apexRedirect("monsite.fr", { fetchImpl: web({ "http:": { status: 302, location: "https://www.monsite.fr/" }, "https:": new Error("certificat") }) });
  check("un registrar qui ne répond qu'en http : la redirection est dite faite, non permanente, et https: false le dit sans en faire une erreur", r.redirects === true && r.permanent === false && r.https === false);
  r = await facade.apexRedirect("monsite.fr", { fetchImpl: web({ "http:": { status: 200 }, "https:": { status: 200 } }) });
  check("une page de parking qui répond 200 : pas de redirection", r.redirects === false && r.status === 200 && r.to === null);
  r = await facade.apexRedirect("monsite.fr", { fetchImpl: web({ "http:": { status: 301, location: "https://www.autre-domaine.fr/" }, "https:": { status: 301, location: "https://www.autre-domaine.fr/" } }) });
  check("une redirection vers un autre domaine, ou vers www en http : pas celle attendue", r.redirects === false && r.to === "https://www.autre-domaine.fr/" && (await facade.apexRedirect("monsite.fr", { fetchImpl: web({ "http:": { status: 301, location: "http://www.monsite.fr/" }, "https:": new Error("x") }) })).redirects === false);
  const e = await rejects(facade.apexRedirect("monsite.fr", { fetchImpl: web({ "http:": new Error("ENOTFOUND"), "https:": new Error("ENOTFOUND") }) }));
  check("un domaine qui ne répond pas : une erreur, jamais « pas de redirection »", e?.code === EXIT.ERROR && /nothing can be concluded/.test(e.message));
  check("... et un nom mal écrit est refusé avant toute lecture", (await rejects(facade.apexRedirect("https://Mon Site", { fetchImpl: async () => { throw new Error("lu"); } })))?.code === EXIT.ERROR);
}

// ── 7. The registrars' sheets ────────────────────────────────────────────────
console.log("\n── Les fiches des registrars ──");
{
  const dir = join(SCRIPTS, "registrar", "providers");
  const { shippedProviders } = await load("registrar/registrar.mjs");
  const missing = [];
  const unmarked = [];
  for (const { provider, meta } of await shippedProviders()) {
    const index = await load(`registrar/providers/${provider}/index.mjs`);
    const sheet = existsSync(join(dir, provider, "SETUP.md")) ? readFileSync(join(dir, provider, "SETUP.md"), "utf8") : "";
    const section = sectionOf(sheet, "redirect");
    if (!section || !/https:\/\/www\.<domain>/.test(section) || !/apex-redirect/.test(section)) missing.push(provider);
    // Driven by its API (read at the source), or by hand with what was not read marked as such.
    const driven = typeof index.setRedirection === "function";
    if (!/to read again on an account|refused on an account/i.test(section)) unmarked.push(provider);
    if (!driven && !/#redirect$/.test(meta.unsupported?.setRedirection ?? "")) missing.push(`${provider} (verbe)`);
  }
  check("chaque registrar a sa section « le domaine nu renvoyé vers www » : par son API ou en une étape à la main, puis la vérification sur le web", missing.length === 0, missing.join(", "));
  check("... et ce qui n'a pas été relu à la source y est marqué « à relire sur un compte » (ou le refus constaté sur un compte, daté)", unmarked.length === 0, unmarked.join(", "));
}

console.log(`\n${checks - failures}/${checks} vérifications`);
process.exitCode = failures ? 1 : 0;
