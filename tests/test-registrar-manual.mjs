#!/usr/bin/env node
// test-registrar-manual.mjs - The registrars WITHOUT an API (GoDaddy, IONOS, Infomaniak, Squarespace:
// scripts/registrar/providers/<name>/), through the registrar facade (rule 6 of the contract): each
// is detected from its domains' public registration data, each verb answers "not supported" (code 6)
// with a section of its procedure that exists, nothing is ever sent anywhere, no key is asked, and
// each procedure gives the steps the person follows by hand, with the zone host's nameservers as the
// skill gives them, never a provider named in their place. Against a fake registration service on
// the loopback: no network, no vault.

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const FACADE = join(SCRIPTS, "registrar", "registrar.mjs");
const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const { EXIT, assertModule } = await load("stack/contract.mjs");
const { MANAGEMENT } = await load("registrar/contract.mjs");

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 400)})`}`);
}

// What each registrar is: its IANA identifiers as the IANA list gave them on 14/10/2026, a name its
// registration data carries, one of its own nameservers, and its dashboard's host.
const MANUAL = {
  godaddy: { iana: [146, 1659], name: "GoDaddy.com, LLC", ns: "ns51.domaincontrol.com", host: "account.godaddy.com" },
  ionos: { iana: [83], name: "IONOS SE", ns: "ns1045.ui-dns.com", host: "www.ionos.com" },
  infomaniak: { iana: [3240], name: "Infomaniak Network SA", ns: "ns11.infomaniak.ch", host: "manager.infomaniak.com" },
  squarespace: { iana: [895, 3827], name: "Squarespace Domains II LLC", ns: "ns-cloud-c1.googledomains.com", host: "account.squarespace.com" },
};

// ── A fake registration service (RDAP), and a trap for any call a manual module would make ──
const records = new Map();
const rdap = createServer((req, res) => {
  const name = decodeURIComponent(req.url.replace(/^\/domain\//, ""));
  const hit = records.get(name);
  res.writeHead(hit ? 200 : 404, { "content-type": "application/rdap+json" });
  res.end(JSON.stringify(hit ?? { errorCode: 404 }));
});
await new Promise((ok) => rdap.listen(0, "127.0.0.1", ok));
const RDAP = `http://127.0.0.1:${rdap.address().port}`;
const record = (registrar, iana) => ({
  objectClassName: "domain",
  entities: [{ objectClassName: "entity", roles: ["registrar"], publicIds: iana ? [{ type: "IANA Registrar ID", identifier: String(iana) }] : [], vcardArray: ["vcard", [["version", {}, "text", "4.0"], ["fn", {}, "text", registrar]]] }],
});

function run(args) {
  return new Promise((ok) => {
    const child = spawn(process.execPath, [FACADE, ...args], { env: { ...process.env, HYPERVIBE_RDAP_URL: RDAP }, windowsHide: true });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => {
      let json = null;
      try {
        json = JSON.parse(out.trim().split("\n").pop());
      } catch {}
      ok({ code, out, err, json });
    });
  });
}

// Any network call from a manual module would go through fetch: it is counted, and refused.
let fetched = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async () => {
  fetched += 1;
  throw new Error("a manual module made a network call");
};

try {
  for (const [provider, info] of Object.entries(MANUAL)) {
    console.log(`\n── ${provider} ──`);
    const mod = await load(`registrar/providers/${provider}/index.mjs`);
    const p = assertModule(mod, MANAGEMENT);
    check("conforms to the registrar contract, said manual, with no key and its dashboard", p.length === 0 && mod.meta.manual === true && !mod.meta.secret && mod.meta.dashboard?.startsWith(`https://${info.host}`), p.join("; "));
    check("recognised by its IANA identifiers and its name, its own nameservers told apart", info.iana.every((id) => mod.meta.rdap.ianaIds.includes(id)) && mod.meta.rdap.names.some((re) => re.test(info.name)) && mod.meta.servesZones.some((re) => re.test(info.ns)) && !mod.meta.servesZones.some((re) => re.test("ana.ns.cloudflare.com")));
    // Every verb: 6, with its procedure, and nothing fetched.
    fetched = 0;
    mod.configure({});
    const setup = readFileSync(join(SCRIPTS, "registrar", "providers", provider, "SETUP.md"), "utf8").replace(/\r\n/g, "\n");
    const anchors = new Set([...setup.matchAll(/\{#([a-z0-9-]+)\}/g)].map((m) => m[1]));
    const said = [];
    for (const [verb, args] of [["check", []], ["nameServers", ["example.fr"]], ["setNameServers", ["example.fr", ["ada.ns.example.net", "bob.ns.example.net"]]]]) {
      try {
        await mod[verb](...args);
        said.push(`${verb}: answered`);
      } catch (e) {
        const anchor = /#([a-z0-9-]+)$/.exec(e.procedure ?? "")?.[1];
        if (e.code !== EXIT.UNSUPPORTED || !anchors.has(anchor)) said.push(`${verb}: ${e.code} ${e.procedure}`);
      }
    }
    const declared = Object.values(mod.meta.unsupported).map((x) => /#([a-z0-9-]+)$/.exec(x)?.[1]);
    check("every verb answers not supported (6), with a section of its procedure that exists; the zone's verbs too", said.length === 0 && declared.every((a) => anchors.has(a)), said.join(" | "));
    check("... and nothing was sent anywhere", fetched === 0);
    const st = await mod.status();
    check("status says it is by hand, with the procedure, never signed in", st.signedIn === false && st.manual === true && /SETUP\.md#name-servers$/.test(st.procedure ?? ""));
    // The procedure: the nameservers as the skill gives them, never a provider named in their place,
    // never a key asked, a password only where the registrar asks it, in its own page.
    const ns = /## The nameservers, by hand \{#name-servers\}([\s\S]*?)\n## /.exec(setup)?.[1] ?? "";
    check("its procedure for the nameservers: numbered steps, the dashboard, the zone host's <ns1> and <ns2>", /^1\. /m.test(ns) && ns.includes(info.host) && ns.includes("`<ns1>`") && ns.includes("`<ns2>`") && /say when it is done/.test(ns));
    check("... no zone host named in their place, no key asked in the conversation", !/cloudflare/i.test(setup) && !/paste|give it to me|colle/i.test(setup));
  }

  // ── Through the facade, as /add-domain runs it ─────────────────────────────────────
  console.log("\n── La façade ──");
  globalThis.fetch = realFetch;
  for (const [provider, info] of Object.entries(MANUAL)) {
    records.clear();
    records.set("monsite.fr", record(info.name, info.iana[0]));
    let r = await run(["detect", "monsite.fr"]);
    check(`detect: a domain registered at ${provider} names its module`, r.code === EXIT.OK && r.json?.provider === provider, r.out);
    records.set("monsite.fr", record(info.name, null));
    r = await run(["detect", "monsite.fr"]);
    check(`... by its name alone when the registry gives no IANA identifier (a national extension)`, r.code === EXIT.OK && r.json?.provider === provider, r.out);
    r = await run(["set-name-servers", "monsite.fr", "ada.ns.example.net", "bob.ns.example.net"]);
    check(`set-name-servers at ${provider}: not supported (6), its procedure named, nothing sent`, r.code === EXIT.UNSUPPORTED && r.json?.ok === false && new RegExp(`providers/${provider}/SETUP\\.md#name-servers$`).test(r.json?.procedure ?? ""), r.out);
    r = await run(["procedure", provider, "name-servers"]);
    check(`procedure ${provider} name-servers: the section alone, to show the person`, r.code === EXIT.OK && /^## The nameservers, by hand/.test(r.json?.text ?? "") && !/## A record/.test(r.json?.text ?? ""), r.out);
  }
  const r = await run(["providers"]);
  const listed = r.json?.providers ?? [];
  check("providers: the four said manual, with no key to file", Object.keys(MANUAL).every((p) => listed.find((x) => x.provider === p)?.manual === true && listed.find((x) => x.provider === p)?.item === null), r.out);
} finally {
  globalThis.fetch = realFetch;
  await new Promise((ok) => rdap.close(ok));
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exitCode = failures ? 1 : 0;
