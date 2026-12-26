// fake-doh.mjs - A public DNS resolver (DNS over HTTPS, JSON) on the loopback, for the dns recettes:
// what scripts/dns/public.mjs reads, through HYPERVIBE_DOH_URL. It answers from a table the recette
// sets, the way the public resolvers answer where it matters: a CNAME answers every type at its
// name, and asked for its SOA it is followed, the SOA given being its target's zone (as a real
// resolver does: RFC 1034 4.3.2, RFC 2308); a name it does not know is NXDOMAIN with the SOA of its
// zone in Authority, a name listed in `servfail` fails (SERVFAIL), a wildcard answers any name under
// its domain.
//
//   const doh = await startFakeDoh();
//   doh.world({ records: { "monsite.fr|MX": [[15, "10 mx.monsite.fr."]] }, zones: { "monsite.fr": ["ns1.x.", "ns2.x."] } });
//   doh.url      -> HYPERVIBE_DOH_URL
//   doh.asked    -> ["name|TYPE", ...]
//   await doh.close()
//
// A recette that runs a script with spawnSync blocks its own process while the script asks: the
// resolver must then live in a process of its own (startFakeDohProcess, lot 8, step 8i), answering
// from a table the recette writes in a file before each run. Same answers, same calls.

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The answer of the resolver for one question, from the table: the body of the JSON reply. */
export function answerFrom(world, name, type) {
  const state = { records: {}, zones: {}, wildcard: null, servfail: [], ...(world ?? {}) };
  const zoneOf = (n) => {
    const labels = n.split(".");
    for (let i = 0; i < labels.length - 1; i += 1) {
      const z = labels.slice(i).join(".");
      if (state.zones[z]) return z;
    }
    return null;
  };
  if (state.servfail.includes(`${name}|${type}`)) return { Status: 2 };
  const zone = zoneOf(name);
  const soaOf = (z) => (z ? [{ name: `${z}.`, type: 6, TTL: 300, data: `${state.zones[z][0]} hostmaster.${z}. 1 7200 3600 1209600 300` }] : []);
  const soa = soaOf(zone);
  const alias = state.records[`${name}|A`]?.find(([t]) => t === 5);
  if (type === "SOA") {
    if (zone === name) return { Status: 0, Answer: soa };
    // A name that is an alias: followed, the SOA given is the zone of its TARGET, never the alias's
    // own (the fake answered the alias's zone, and the recettes could not see the defect: final
    // review, 20/10/2026).
    if (alias) return { Status: 0, Answer: [{ name: `${name}.`, type: 5, TTL: 300, data: alias[1] }], Authority: soaOf(zoneOf(String(alias[1]).toLowerCase().replace(/\.$/, ""))) };
    return { Status: 0, Authority: soa };
  }
  if (type === "NS" && zone === name) return { Status: 0, Answer: state.zones[zone].map((ns) => ({ name: `${name}.`, type: 2, TTL: 300, data: ns })) };
  const own = state.records[`${name}|${type}`];
  if (own) return { Status: 0, Answer: own.map(([t, data]) => ({ name: `${name}.`, type: t, TTL: 300, data })) };
  const cname = state.records[`${name}|A`]?.find(([t]) => t === 5);
  if (cname && type !== "A") return { Status: 0, Answer: [{ name: `${name}.`, type: 5, TTL: 300, data: cname[1] }] };
  if (state.wildcard && name.endsWith(`.${state.wildcard.domain}`) && (type === "A" || type === "AAAA")) {
    return { Status: 0, Answer: type === "A" ? [{ name: `${name}.`, type: 1, TTL: 300, data: state.wildcard.address }] : [] };
  }
  return { Status: 3, Authority: soa };
}

/** The question a request carries: its name (lower case, without the final dot) and its type. */
function questionOf(req) {
  const u = new URL(req.url, "http://x");
  const raw = String(u.searchParams.get("name")).toLowerCase();
  return { name: raw.endsWith(".") ? raw.slice(0, -1) : raw, type: String(u.searchParams.get("type")).toUpperCase() };
}

export async function startFakeDoh() {
  let state = { records: {}, zones: {}, wildcard: null, servfail: [] };
  const asked = [];
  const server = createServer((req, res) => {
    const { name, type } = questionOf(req);
    asked.push(`${name}|${type}`);
    res.writeHead(200, { "content-type": "application/dns-json" });
    res.end(JSON.stringify(answerFrom(state, name, type)));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    asked,
    world({ records = {}, zones = {}, wildcard = null, servfail = [] } = {}) {
      state = { records, zones, wildcard, servfail };
      asked.length = 0;
    },
    close: () => new Promise((ok) => server.close(ok)),
  };
}

// The resolver in a process of its own: it reads its table from a file at every question, and
// writes every question to another, so that a recette blocked in spawnSync is still answered.
const CHILD = `
import { createServer } from "node:http";
import { appendFileSync, readFileSync } from "node:fs";
const { answerFrom } = await import(process.env.HV_DOH_FIXTURE);
const server = createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  const raw = String(u.searchParams.get("name")).toLowerCase();
  const name = raw.endsWith(".") ? raw.slice(0, -1) : raw;
  const type = String(u.searchParams.get("type")).toUpperCase();
  appendFileSync(process.env.HV_DOH_ASKED, name + "|" + type + "\\n");
  let world = {};
  try { world = JSON.parse(readFileSync(process.env.HV_DOH_WORLD, "utf8")); } catch {}
  res.writeHead(200, { "content-type": "application/dns-json" });
  res.end(JSON.stringify(answerFrom(world, name, type)));
});
server.listen(0, "127.0.0.1", () => console.log("http://127.0.0.1:" + server.address().port));
`;

export async function startFakeDohProcess() {
  const dir = mkdtempSync(join(tmpdir(), "hv-doh-"));
  const worldFile = join(dir, "world.json");
  const askedFile = join(dir, "asked.txt");
  writeFileSync(worldFile, "{}");
  writeFileSync(askedFile, "");
  const child = spawn(process.execPath, ["--input-type=module", "-e", CHILD], {
    env: { ...process.env, HV_DOH_FIXTURE: import.meta.url, HV_DOH_WORLD: worldFile, HV_DOH_ASKED: askedFile },
    stdio: ["ignore", "pipe", "inherit"],
    windowsHide: true,
  });
  const url = await new Promise((ok, fail) => {
    let out = "";
    child.stdout.on("data", (d) => {
      out += String(d);
      const m = /http:\/\/127\.0\.0\.1:\d+/.exec(out);
      if (m) ok(m[0]);
    });
    child.on("exit", (code) => fail(new Error(`the fake resolver stopped (code ${code})`)));
  });
  return {
    url,
    get asked() {
      return readFileSync(askedFile, "utf8").split("\n").filter(Boolean);
    },
    world({ records = {}, zones = {}, wildcard = null, servfail = [] } = {}) {
      writeFileSync(worldFile, JSON.stringify({ records, zones, wildcard, servfail }));
      writeFileSync(askedFile, "");
    },
    close: () =>
      new Promise((ok) => {
        child.once("exit", () => {
          rmSync(dir, { recursive: true, force: true });
          ok();
        });
        child.kill();
      }),
  };
}
