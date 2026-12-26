#!/usr/bin/env node
// test-registrar-namecheap.mjs - The registrar module for Namecheap (scripts/registrar/providers/
// namecheap/), through the registrar facade: the key sent in a POST form, never in an address nor
// in what is printed, with this machine's IPv4; a refused key and a refused address each said with
// their procedure; a domain split as Namecheap splits it (example + co.uk) from the account's own
// list, which also proves it is held; a nameserver list read back; the zone READ, and never written
// through setHosts (which replaces the whole zone). Against a fake Namecheap XML API on the loopback
// that answers as its documentation and official SDK say (read on 14/10/2026). No network, no vault.

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const FACADE = join(SCRIPTS, "registrar", "registrar.mjs");
const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const { EXIT, assertModule } = await load("stack/contract.mjs");
const { MANAGEMENT } = await load("registrar/contract.mjs");
const namecheap = await load("registrar/providers/namecheap/index.mjs");
const USER = "atelierjo";
const KEY = "cle-namecheap-de-recette";
const IP = "203.0.113.10";

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 400)})`}`);
}
async function rejects(promise) {
  try {
    await promise;
    return null;
  } catch (e) {
    return e;
  }
}

// ── The fake Namecheap XML API ──────────────────────────────────────────────────
let state;
const reset = (o = {}) => {
  state = {
    allowed: [IP],
    domains: {
      // Namecheap's search matches part of a name: asked for example.co.uk, it also lists this one,
      // and first. The split must take the exact name.
      "monexample.co.uk": { ours: true, ns: ["dns1.registrar-servers.com", "dns2.registrar-servers.com"], hosts: [] },
      "example.co.uk": {
        ours: true,
        ns: ["dns1.registrar-servers.com", "dns2.registrar-servers.com"],
        hosts: [
          { HostId: "1", Name: "@", Type: "A", Address: "198.54.117.1", MXPref: "10", TTL: "1799" },
          { HostId: "2", Name: "@", Type: "TXT", Address: "v=spf1 include:spf.efwd.registrar-servers.com ~all", MXPref: "10", TTL: "1799" },
          { HostId: "3", Name: "@", Type: "MX", Address: "eforward1.registrar-servers.com.", MXPref: "10", TTL: "1799" },
          { HostId: "4", Name: "www", Type: "CNAME", Address: "parkingpage.namecheap.com.", MXPref: "10", TTL: "1799" },
        ],
      },
      "ailleurs.com": { ours: false, ns: ["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"], hosts: [] },
    },
    delayed: false,
    busy: false,
    seen: [],
    ...o,
  };
};
reset();
const xml = (status, inner) => `<?xml version="1.0" encoding="utf-8"?>\n<ApiResponse Status="${status}" xmlns="http://api.namecheap.com/xml.response"><Errors>${status === "ERROR" ? inner : ""}</Errors><Warnings /><RequestedCommand>x</RequestedCommand><CommandResponse>${status === "OK" ? inner : ""}</CommandResponse><Server>X</Server><GMTTimeDifference>+0:00</GMTTimeDifference><ExecutionTime>0.01</ExecutionTime></ApiResponse>`;
const error = (number, text) => xml("ERROR", `<Error Number="${number}">${text}</Error>`);
const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const form = new URLSearchParams(raw);
    const command = form.get("Command");
    state.seen.push({ method: req.method, url: req.url, command, form: Object.fromEntries(form) });
    const send = (body, status = 200) => {
      res.writeHead(status, { "content-type": "text/xml" });
      res.end(body);
    };
    if (state.busy) return send("Too many requests", 405);
    if (form.get("ApiUser") !== USER || form.get("ApiKey") !== KEY || form.get("UserName") !== USER) return send(error("1011102", "API Key is invalid or API access has not been enabled"));
    if (!state.allowed.includes(form.get("ClientIp"))) return send(error("1011150", `Invalid request IP: ${form.get("ClientIp")}`));
    if (command === "namecheap.users.getBalances") return send(xml("OK", '<UserGetBalancesResult Currency="USD" AvailableBalance="60.00" AccountBalance="60.00" />'));
    if (command === "namecheap.domains.getList") {
      const term = form.get("SearchTerm") ?? "";
      const list = Object.keys(state.domains).filter((d) => d.includes(term)).map((d, i) => `<Domain ID="${i + 1}" Name="${d}" User="${USER}" IsOurDNS="${state.domains[d].ours}" />`).join("");
      return send(xml("OK", `<DomainGetListResult>${list}</DomainGetListResult><Paging><TotalItems>1</TotalItems></Paging>`));
    }
    const name = `${form.get("SLD")}.${form.get("TLD")}`;
    const d = state.domains[name];
    if (/^namecheap\.domains\.dns\./.test(command) && !d) return send(error("2019166", "Domain not found"));
    if (command === "namecheap.domains.dns.getList") return send(xml("OK", `<DomainDNSGetListResult Domain="${name}" IsUsingOurDNS="${d.ours}">${d.ns.map((h) => `<Nameserver>${h}</Nameserver>`).join("")}</DomainDNSGetListResult>`));
    if (command === "namecheap.domains.dns.setCustom") {
      const list = String(form.get("Nameservers") ?? "").split(",").filter(Boolean);
      if (list.length < 2) return send(error("2011151", "Nameservers are invalid"));
      if (!state.delayed) {
        d.ns = list;
        d.ours = false;
      }
      return send(xml("OK", `<DomainDNSSetCustomResult Domain="${name}" Updated="true" />`));
    }
    if (command === "namecheap.domains.dns.getHosts") {
      if (!d.ours) return send(error("2030288", "Cannot complete this command as this domain is not using proper DNS servers"));
      return send(xml("OK", `<DomainDNSGetHostsResult Domain="${name}" EmailType="FWD" IsUsingOurDNS="true">${d.hosts.map((h) => `<host HostId="${h.HostId}" Name="${h.Name}" Type="${h.Type}" Address="${h.Address}" MXPref="${h.MXPref}" TTL="${h.TTL}" AssociatedAppTitle="" FriendlyName="" IsActive="true" IsDDNSEnabled="false" />`).join("")}</DomainDNSGetHostsResult>`));
    }
    if (command === "namecheap.domains.dns.setHosts") {
      d.hosts = [];
      return send(xml("OK", `<DomainDNSSetHostsResult Domain="${name}" IsSuccess="true" />`));
    }
    return send(error("2010324", "Unknown command"));
  });
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const API = `http://127.0.0.1:${server.address().port}`;

function run(args, env = {}, input = null) {
  return new Promise((ok) => {
    const child = spawn(process.execPath, [FACADE, ...args], { env: { ...process.env, HYPERVIBE_NAMECHEAP_API: API, NAMECHEAP_USER: USER, NAMECHEAP_API_KEY: KEY, HYPERVIBE_NAMECHEAP_CLIENT_IP: IP, ...env }, windowsHide: true });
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
    child.stdin.end(input ?? "");
  });
}
const noKey = (r) => !`${r.out}${r.err}`.includes(KEY);
const P = ["--provider", "namecheap"];

try {
  // ── The module ────────────────────────────────────────────────────────────────────
  {
    const p = assertModule(namecheap, MANAGEMENT);
    check("the module conforms to the registrar contract; writing a record declared by hand", p.length === 0 && /SETUP\.md#records$/.test(namecheap.meta.unsupported.putRecord ?? "") && typeof namecheap.putRecord !== "function", p.join("; "));
    check("its domains recognised by Namecheap's IANA identifier (1068), its own nameservers told apart", namecheap.meta.rdap.ianaIds.includes(1068) && namecheap.meta.servesZones.some((re) => re.test("dns1.registrar-servers.com")) && !namecheap.meta.servesZones.some((re) => re.test("ana.ns.cloudflare.com")));
    check("its keys are those the vault already holds (item NAMECHEAP, fields user and api_key)", namecheap.meta.secret.item === "NAMECHEAP" && namecheap.meta.secret.fields.user === "user" && namecheap.meta.secret.fields.key === "api_key");
    let asked = 0;
    namecheap.configure({ credential: () => { asked += 1; return null; }, env: { HYPERVIBE_NAMECHEAP_API: "https://evil.example", NAMECHEAP_USER: "u", NAMECHEAP_API_KEY: "k" } });
    const e = await rejects(namecheap.check());
    check("Namecheap is the real one unless a recette names its loopback, and its keys are never the environment's", asked === 1 && e?.code === EXIT.NOT_CONFIGURED);
  }

  // ── check ─────────────────────────────────────────────────────────────────────────
  reset();
  let r = await run(["check", ...P]);
  check("check: the key answers, the account is the API user", r.code === EXIT.OK && r.json?.account === USER, r.out + r.err);
  check("... the key in a POST form with this machine's IPv4, never in the address, nor in what is printed", state.seen.every((s) => s.method === "POST" && !s.url.includes(KEY) && s.form.ClientIp === IP) && noKey(r));
  r = await run(["check", ...P], { NAMECHEAP_API_KEY: "une-autre-cle" });
  check("a key Namecheap refuses (1011102): wrong, or API access not enabled; exit 1, the procedure", r.code === EXIT.ERROR && /1011102/.test(r.json?.error ?? "") && /SETUP\.md#keys/.test(r.json?.procedure ?? "") && noKey(r), r.out);
  reset({ allowed: ["198.51.100.7"] });
  r = await run(["check", ...P]);
  check("this machine's address not allowed (1011150): the address named, the procedure to add it", r.code === EXIT.ERROR && new RegExp(IP.replace(/\./g, "\\.")).test(r.json?.error ?? "") && /SETUP\.md#address/.test(r.json?.procedure ?? ""), r.out);
  reset();
  r = await run(["check", ...P], { HYPERVIBE_NAMECHEAP_CLIENT_IP: "" });
  check("this machine's address unreadable: refused, nothing sent", r.code === EXIT.ERROR && state.seen.length === 0, r.out);
  reset({ busy: true });
  r = await run(["check", ...P]);
  check("Namecheap limits the calls (HTTP 405): said, with the wait, exit 1", r.code === EXIT.ERROR && /wait/.test(r.json?.error ?? ""), r.out);

  // ── name-servers ──────────────────────────────────────────────────────────────────
  reset();
  r = await run(["name-servers", "example.co.uk", ...P]);
  const get = state.seen.find((s) => s.command === "namecheap.domains.dns.getList");
  check("name-servers: the domain split as Namecheap splits it (example + co.uk), from the account's list, by its exact name and never a neighbour the search also returns", r.code === EXIT.OK && get?.form.SLD === "example" && get.form.TLD === "co.uk", r.out);
  check("... the list Namecheap holds, its own DNS said", JSON.stringify(r.json?.nameServers) === JSON.stringify(["dns1.registrar-servers.com", "dns2.registrar-servers.com"]) && r.json.own === true, r.out);
  r = await run(["name-servers", "autre.com", ...P]);
  check("a domain the account's list does not hold: absent (4), nothing else asked", r.code === EXIT.NOT_FOUND && !state.seen.some((s) => s.command === "namecheap.domains.dns.getList" && s.form.SLD === "autre"), r.out);

  // ── set-name-servers ─────────────────────────────────────────────────────────────
  reset();
  r = await run(["set-name-servers", "example.co.uk", "ada.ns.cloudflare.com", "bob.ns.cloudflare.com", ...P]);
  const set = state.seen.find((s) => s.command === "namecheap.domains.dns.setCustom");
  check("set-name-servers: the list sent as Namecheap takes it, updated, read back, not pending", r.code === EXIT.OK && set?.form.Nameservers === "ada.ns.cloudflare.com,bob.ns.cloudflare.com" && set.form.SLD === "example" && r.json?.pending === false, r.out);
  check("... no key in what it prints", noKey(r));
  reset({ delayed: true });
  r = await run(["set-name-servers", "example.co.uk", "ada.ns.cloudflare.com", "bob.ns.cloudflare.com", ...P]);
  check("not applied yet: the old list read back, said pending, never done (rule 2)", r.code === EXIT.OK && r.json?.pending === true, r.out);

  // ── The zone, read only ───────────────────────────────────────────────────────────
  reset();
  r = await run(["records", "example.co.uk", ...P]);
  const recs = r.json?.records ?? [];
  check("records: Namecheap's hosts read, full names, an MX with its priority, a CNAME without its final dot", r.code === EXIT.OK && recs.length === 4 && recs.some((x) => x.type === "MX" && x.priority === 10 && x.content === "eforward1.registrar-servers.com") && recs.some((x) => x.type === "CNAME" && x.name === "www.example.co.uk" && x.content === "parkingpage.namecheap.com"), r.out);
  r = await run(["records", "ailleurs.com", ...P]);
  check("a zone Namecheap does not serve (2030288): said, exit 1", r.code === EXIT.ERROR && /does not use Namecheap's DNS/.test(r.json?.error ?? ""), r.out);
  reset();
  r = await run(["put-record", "example.co.uk", ...P], {}, JSON.stringify({ type: "CNAME", name: "app.example.co.uk", content: "cname.host.test" }));
  check("put-record: by hand (6), with the procedure, and setHosts, which replaces the whole zone, never called", r.code === EXIT.UNSUPPORTED && /SETUP\.md#records/.test(r.json?.procedure ?? "") && !state.seen.some((s) => s.command === "namecheap.domains.dns.setHosts") && state.domains["example.co.uk"].hosts.length === 4, r.out);
  r = await run(["delete-record", "example.co.uk", "2", ...P]);
  check("delete-record: by hand too (6)", r.code === EXIT.UNSUPPORTED && !state.seen.some((s) => s.command === "namecheap.domains.dns.setHosts"), r.out);

  // ── providers, procedure ──────────────────────────────────────────────────────────
  r = await run(["providers"]);
  check("providers: Namecheap names the item of its keys in the vault", r.code === EXIT.OK && (r.json?.providers ?? []).find((p) => p.provider === "namecheap")?.item === "NAMECHEAP", r.out);
  r = await run(["procedure", "namecheap", "keys"]);
  check("the procedure for the key: the password typed at Namecheap, the window, never the conversation", r.code === EXIT.OK && /password/.test(r.json?.text ?? "") && /window/.test(r.json?.text ?? "") && /--name NAMECHEAP/.test(r.json?.text ?? "") && /never in the conversation/.test(r.json?.text ?? ""), r.out);
  r = await run(["procedure", "namecheap"]);
  check("... and its whole procedure says who API access is open to, and the way by hand otherwise", r.code === EXIT.OK && /20 domains/.test(r.json?.text ?? "") && /## By hand/.test(r.json?.text ?? ""), r.out);
  r = await run(["procedure", "namecheap", "address"]);
  check("the procedure for this machine's address: read in IPv4, added to the whitelist", r.code === EXIT.OK && /ipify/.test(r.json?.text ?? "") && /Whitelisted IPs/.test(r.json?.text ?? ""), r.out);
} finally {
  await new Promise((ok) => server.close(ok));
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exitCode = failures ? 1 : 0;
