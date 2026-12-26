#!/usr/bin/env node
// test-registrar-porkbun.mjs - The registrar module for Porkbun (scripts/registrar/providers/
// porkbun/), through the registrar facade: the keys sent in the body of each call, never in an
// address nor in what is printed; a domain without API access, a key without a right, each said
// with its procedure; a nameserver list read back; ONE record written in the zone Porkbun serves
// (decision D3) without touching the others. Against a fake Porkbun API on the loopback that answers
// as its specification 3.62 says (read on 14/10/2026): every call a POST, errors by stable code,
// ping answering even with wrong keys (only credentialsValid tells), names read back in full. No
// network, no vault. The bare domain's URL forwarding (21/11/2026), as the reference 3.109 says it:
// list, add and delete only (no change in place), `wildcard` and `includePath` required, the right
// "dns" to write; a forward refused while records of the same name could conflict (Porkbun's help
// page), as its parking does (an ALIAS to pixie.porkbun.com). The refusal's code is the fake's: the
// reference names none.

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
const porkbun = await load("registrar/providers/porkbun/index.mjs");
const KEYS = { key: "pk1_cle_de_recette", secret: "sk1_secret_de_recette" };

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

// ── The fake Porkbun API ────────────────────────────────────────────────────────
let state;
let n = 100;
const reset = (o = {}) => {
  state = {
    domains: {
      "example.com": {
        apiAccess: true,
        ns: ["curitiba.ns.porkbun.com", "fortaleza.ns.porkbun.com"],
        records: [
          { id: "11", name: "example.com", type: "A", content: "44.227.65.245", ttl: "600", prio: "0", notes: "" },
          { id: "12", name: "example.com", type: "TXT", content: "v=spf1 include:_spf.porkbun.com ~all", ttl: "600", prio: "0", notes: "" },
          { id: "13", name: "www.example.com", type: "CNAME", content: "example.com", ttl: "600", prio: "0", notes: "" },
        ],
      },
      "ferme.com": { apiAccess: false, ns: ["curitiba.ns.porkbun.com", "fortaleza.ns.porkbun.com"], records: [] },
      // Porkbun's parking, as a domain bought there carries it.
      "parque.com": {
        apiAccess: true,
        ns: ["curitiba.ns.porkbun.com", "fortaleza.ns.porkbun.com"],
        records: [
          { id: "21", name: "parque.com", type: "ALIAS", content: "pixie.porkbun.com", ttl: "600", prio: "0", notes: "" },
          { id: "22", name: "*.parque.com", type: "CNAME", content: "pixie.porkbun.com", ttl: "600", prio: "0", notes: "" },
          { id: "23", name: "www.parque.com", type: "CNAME", content: "site.host.test", ttl: "600", prio: "0", notes: "" },
        ],
        forwards: [],
      },
    },
    scopes: ["read", "domains", "dns"],
    delayed: false,
    seen: [],
    ...o,
  };
};
reset();
const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const path = new URL(req.url, "http://x").pathname.replace(/^\/api\/json\/v3/, "");
    const body = raw ? JSON.parse(raw) : {};
    state.seen.push({ method: req.method, path, url: req.url, body });
    const send = (status, payload) => {
      res.writeHead(status, { "content-type": "application/json", "x-api-version": "3.62" });
      res.end(JSON.stringify(payload));
    };
    const error = (status, code, message, extra = {}) => send(status, { status: "ERROR", code, message, requestId: "r-1", ...extra });
    const good = body.apikey === KEYS.key && body.secretapikey === KEYS.secret;
    if (path === "/ping") return send(200, { status: "SUCCESS", yourIp: "203.0.113.10", ...(good ? { credentialsValid: true, account: "atelier-jo", scopes: state.scopes } : { credentialsValid: false }) });
    if (!body.apikey) return error(400, "API_KEY_REQUIRED", "An API key is required.");
    if (!good) return error(400, "INVALID_API_KEYS_001", "Invalid API key. (001)");
    const m = /^\/(domain\/getNs|domain\/updateNs|dns\/retrieve|dns\/create|dns\/delete|domain\/getUrlForwarding|domain\/addUrlForward|domain\/deleteUrlForward)\/([^/]+)(?:\/([^/]+))?$/.exec(path);
    if (!m) return error(404, "NOT_FOUND", "Unknown endpoint.");
    const d = state.domains[decodeURIComponent(m[2])];
    if (!d) return error(404, "DOMAIN_NOT_FOUND", "The domain is not in this account", { account: "atelier-jo" });
    if (!d.apiAccess) return error(403, "API_ACCESS_DISABLED", "The domain is not opted in to API access.");
    const need = { "domain/getNs": "read", "dns/retrieve": "read", "domain/updateNs": "domains", "dns/create": "dns", "dns/delete": "dns", "domain/getUrlForwarding": "read", "domain/addUrlForward": "dns", "domain/deleteUrlForward": "dns" }[m[1]];
    if (!state.scopes.includes(need)) return error(403, "INSUFFICIENT_SCOPE", "The API key does not have the required scope.", { requiredScope: need, keyScopes: state.scopes });
    if (m[1] === "domain/getNs") return send(200, { status: "SUCCESS", ns: d.ns });
    if (m[1] === "domain/updateNs") {
      if (!Array.isArray(body.ns) || body.ns.length < 2) return error(400, "INVALID_NS", "At least two nameservers are required.");
      if (!state.delayed) d.ns = [...body.ns];
      return send(200, { status: "SUCCESS" });
    }
    if (m[1] === "dns/retrieve") return send(200, { status: "SUCCESS", cloudflare: "disabled", records: d.records });
    if (m[1] === "dns/create") {
      const id = String((n += 1));
      const fq = body.name ? `${body.name}.${m[2]}` : m[2];
      d.records.push({ id, name: fq, type: body.type, content: body.content, ttl: body.ttl ?? "600", prio: "0", notes: "" });
      const ours = d.ns.every((h) => /\.ns\.porkbun\.com$/.test(h));
      return send(200, { status: "SUCCESS", id: Number(id), ...(ours ? {} : { warnings: ["The domain does not use Porkbun's nameservers: this record does NOT affect what resolves."] }) });
    }
    if (m[1] === "dns/delete") {
      const before = d.records.length;
      d.records = d.records.filter((r) => r.id !== m[3]);
      return d.records.length < before ? send(200, { status: "SUCCESS" }) : error(400, "RECORD_NOT_FOUND", "Invalid record ID.");
    }
    d.forwards ??= [];
    if (m[1] === "domain/getUrlForwarding") return send(200, { status: "SUCCESS", forwards: d.forwards });
    if (m[1] === "domain/addUrlForward") {
      for (const k of ["location", "type", "includePath", "wildcard"]) if (body[k] === undefined) return error(400, "INVALID_VALUE", `The field ${k} is required.`);
      const host = body.subdomain ? `${body.subdomain}.${m[2]}` : m[2];
      if (d.records.some((x) => x.name === host && ["A", "AAAA", "CNAME", "ALIAS"].includes(x.type))) return error(400, "URL_FORWARD_CONFLICT", "Some DNS records on this host could conflict with the URL forward: delete them first.");
      const redirectType = body.redirectType ?? (body.type === "permanent" ? "301" : body.type === "masked" ? "masked" : "302");
      d.forwards.push({ id: String((n += 1)), subdomain: body.subdomain ?? "", location: body.location, type: redirectType === "301" ? "permanent" : redirectType === "masked" ? "masked" : "temporary", redirectType, includePath: body.includePath, wildcard: body.wildcard });
      return send(200, { status: "SUCCESS" });
    }
    if (m[1] === "domain/deleteUrlForward") {
      const before = d.forwards.length;
      d.forwards = d.forwards.filter((x) => x.id !== m[3]);
      return d.forwards.length < before ? send(200, { status: "SUCCESS" }) : error(400, "INVALID_RECORD_ID", "URL forward record ID was not found.");
    }
    return error(404, "NOT_FOUND", "Unknown endpoint.");
  });
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const API = `http://127.0.0.1:${server.address().port}`;

function run(args, env = {}, input = null) {
  return new Promise((ok) => {
    const child = spawn(process.execPath, [FACADE, ...args], { env: { ...process.env, HYPERVIBE_PORKBUN_API: API, PORKBUN_API_KEY: KEYS.key, PORKBUN_SECRET_KEY: KEYS.secret, ...env }, windowsHide: true });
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
const noKey = (r) => ![KEYS.key, KEYS.secret].some((k) => `${r.out}${r.err}`.includes(k));
const changes = () => state.seen.filter((s) => /^\/(?:domain\/updateNs|dns\/create|dns\/delete|domain\/addUrlForward|domain\/deleteUrlForward)/.test(s.path));
const P = ["--provider", "porkbun"];

try {
  // ── The module ────────────────────────────────────────────────────────────────────
  {
    const p = assertModule(porkbun, MANAGEMENT);
    check("the module conforms to the registrar contract", p.length === 0, p.join("; "));
    check("its domains recognised by Porkbun's IANA identifier (1861), its own nameservers told apart", porkbun.meta.rdap.ianaIds.includes(1861) && porkbun.meta.servesZones.some((re) => re.test("curitiba.ns.porkbun.com")) && !porkbun.meta.servesZones.some((re) => re.test("ana.ns.cloudflare.com")));
    check("its keys are those the vault already holds (item PORKBUN, fields api_key and secret_key), its changes guarded", porkbun.meta.secret.item === "PORKBUN" && porkbun.meta.secret.fields.key === "api_key" && porkbun.meta.secret.fields.secret === "secret_key" && porkbun.meta.guard.some((g) => g.host === "api.porkbun.com"));
    let asked = 0;
    porkbun.configure({ credential: () => { asked += 1; return null; }, env: { HYPERVIBE_PORKBUN_API: "https://evil.example", PORKBUN_API_KEY: "a", PORKBUN_SECRET_KEY: "b" } });
    const e = await rejects(porkbun.check());
    check("Porkbun is the real one unless a recette names its loopback, and its keys are never the environment's", asked === 1 && e?.code === EXIT.NOT_CONFIGURED);
  }

  // ── check ─────────────────────────────────────────────────────────────────────────
  reset();
  let r = await run(["check", ...P]);
  check("check: the keys answer, the account and the key's rights named", r.code === EXIT.OK && r.json?.account === "atelier-jo" && JSON.stringify(r.json.scopes) === JSON.stringify(["read", "domains", "dns"]), r.out + r.err);
  check("... the keys in the body of the call, never in its address, nor in what is printed", state.seen.every((s) => s.method === "POST" && !s.url.includes(KEYS.key) && !s.url.includes(KEYS.secret)) && noKey(r));
  r = await run(["check", ...P], { PORKBUN_SECRET_KEY: "un-autre-secret" });
  check("wrong keys: ping answers anyway, credentialsValid false is read, said, exit 1, the procedure for new keys", r.code === EXIT.ERROR && /not valid/.test(r.json?.error ?? "") && /SETUP\.md#keys/.test(r.json?.procedure ?? ""), r.out);

  // ── name-servers ──────────────────────────────────────────────────────────────────
  reset();
  r = await run(["name-servers", "example.com", ...P]);
  check("name-servers: the list Porkbun holds, its own nameservers said, nothing changed", r.code === EXIT.OK && JSON.stringify(r.json?.nameServers) === JSON.stringify(["curitiba.ns.porkbun.com", "fortaleza.ns.porkbun.com"]) && r.json.own === true && changes().length === 0, r.out);
  r = await run(["name-servers", "autre.com", ...P]);
  check("a domain the account does not hold (DOMAIN_NOT_FOUND): absent (4)", r.code === EXIT.NOT_FOUND, r.out);
  r = await run(["name-servers", "ferme.com", ...P]);
  check("a domain without API access: its words, exit 1, the procedure to turn it on", r.code === EXIT.ERROR && /API_ACCESS_DISABLED|opted in/.test(r.json?.error ?? "") && /SETUP\.md#api-access/.test(r.json?.procedure ?? ""), r.out);

  // ── set-name-servers ─────────────────────────────────────────────────────────────
  reset();
  r = await run(["set-name-servers", "example.com", "ada.ns.cloudflare.com", "bob.ns.cloudflare.com", ...P]);
  const update = state.seen.find((s) => s.path.startsWith("/domain/updateNs"));
  check("set-name-servers: the list sent as a set, read back, not pending", r.code === EXIT.OK && JSON.stringify(update?.body?.ns) === JSON.stringify(["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"]) && r.json?.pending === false, r.out);
  check("... no key in what it prints", noKey(r));
  reset({ delayed: true });
  r = await run(["set-name-servers", "example.com", "ada.ns.cloudflare.com", "bob.ns.cloudflare.com", ...P]);
  check("accepted but not applied yet: read back still old, said pending, never done (rule 2)", r.code === EXIT.OK && r.json?.pending === true, r.out);
  reset({ scopes: ["read"] });
  r = await run(["set-name-servers", "example.com", "ada.ns.cloudflare.com", "bob.ns.cloudflare.com", ...P]);
  check("a read-only key: refused, the right missing named, exit 1, the procedure for keys with that right", r.code === EXIT.ERROR && /"domains"/.test(r.json?.error ?? "") && /SETUP\.md#keys/.test(r.json?.procedure ?? ""), r.out);

  // ── The zone Porkbun serves (D3) ──────────────────────────────────────────────────
  reset();
  r = await run(["records", "example.com", ...P]);
  const recs = r.json?.records ?? [];
  check("records: Porkbun's full names, its identifiers, its numbers read as numbers", r.code === EXIT.OK && recs.some((x) => x.id === "13" && x.type === "CNAME" && x.name === "www.example.com" && x.content === "example.com" && x.ttl === 600), r.out);
  reset();
  r = await run(["put-record", "example.com", ...P], {}, JSON.stringify({ type: "CNAME", name: "app.example.com", content: "cname.host.test" }));
  const created = state.seen.find((s) => s.path.startsWith("/dns/create"));
  check("put-record: a subdomain's CNAME created under its relative name, read back, with Porkbun's identifier", r.code === EXIT.OK && created?.body?.name === "app" && created.body.type === "CNAME" && created.body.content === "cname.host.test" && /^\d+$/.test(r.json?.written?.id ?? ""), r.out);
  check("... the rest of the zone untouched", state.domains["example.com"].records.length === 4);
  reset();
  r = await run(["put-record", "example.com", ...P], {}, JSON.stringify({ type: "A", name: "example.com", content: "76.76.21.21" }));
  check("an address over another one: refused, naming it, nothing sent", r.code === EXIT.ERROR && /44\.227\.65\.245/.test(r.json?.error ?? "") && changes().length === 0, r.out);
  reset();
  r = await run(["put-record", "example.com", "--replace", ...P], {}, JSON.stringify({ type: "A", name: "example.com", content: "76.76.21.21" }));
  const steps = changes().map((s) => s.path.split("/").slice(0, 3).join("/"));
  check("... with --replace: the old one removed by its identifier, then the new one created, read back", r.code === EXIT.OK && steps.join(",") === "/dns/delete,/dns/create" && changes()[0].path.endsWith("/11") && state.domains["example.com"].records.filter((x) => x.type === "A").map((x) => x.content).join() === "76.76.21.21", r.out);
  reset();
  r = await run(["put-record", "example.com", ...P], {}, JSON.stringify({ type: "TXT", name: "example.com", content: "v=spf1 include:spf.brevo.com ~all" }));
  check("a second SPF beside the first: refused, nothing sent", r.code === EXIT.ERROR && /policy/.test(r.json?.error ?? "") && changes().length === 0, r.out);
  reset();
  r = await run(["put-record", "example.com", ...P], {}, JSON.stringify({ type: "MX", name: "example.com", content: "mx.example.net", priority: 10 }));
  check("a type this module does not write (MX): not supported (6), by hand, nothing sent", r.code === EXIT.UNSUPPORTED && /SETUP\.md#records/.test(r.json?.procedure ?? "") && changes().length === 0, r.out);
  reset();
  state.domains["example.com"].ns = ["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"];
  r = await run(["put-record", "example.com", ...P], {}, JSON.stringify({ type: "A", name: "app.example.com", content: "1.2.3.4" }));
  check("a domain on other nameservers: written, and Porkbun's warning that it answers nowhere passed on", r.code === EXIT.OK && (r.json?.warnings ?? []).some((w) => /does NOT affect/.test(w)), r.out);
  reset();
  r = await run(["delete-record", "example.com", "13", ...P]);
  check("delete-record: by Porkbun's identifier, read back gone, the others kept", r.code === EXIT.OK && r.json?.deleted === true && !state.domains["example.com"].records.some((x) => x.id === "13") && state.domains["example.com"].records.length === 2, r.out);
  reset();
  r = await run(["delete-record", "example.com", "999", ...P]);
  check("... one that is not there: not deleted, nothing sent", r.code === EXIT.OK && r.json?.deleted === false && changes().length === 0, r.out);

  // ── The bare domain's URL forwarding (21/11/2026) ─────────────────────────────────
  check("le module porte la redirection du domaine nu : plus rien de « à la main » pour elle, et le garde-fou voit l'ajout et le retrait (la lecture passe)", typeof porkbun.redirection === "function" && typeof porkbun.setRedirection === "function" && !porkbun.meta.unsupported.redirection && !porkbun.meta.unsupported.setRedirection && porkbun.meta.guard[0].asks.some((a) => /domain\/addUrlForward\//.test(a)) && porkbun.meta.guard[0].asks.some((a) => /domain\/deleteUrlForward\//.test(a)) && porkbun.meta.guard[0].passes.some((p) => /domain\/getUrlForwarding\//.test(p)));
  reset();
  porkbun.configure({ env: { HYPERVIBE_PORKBUN_API: API, PORKBUN_API_KEY: KEYS.key, PORKBUN_SECRET_KEY: KEYS.secret } });
  check("redirection : aucune chez Porkbun : null, rien d'écrit", (await porkbun.redirection("parque.com")) === null && changes().length === 0);
  const absentDomain = await rejects(porkbun.redirection("autre.com"));
  check("... un domaine que le compte ne tient pas (DOMAIN_NOT_FOUND) : absent (4)", absentDomain?.code === EXIT.NOT_FOUND, absentDomain?.message);
  reset();
  r = await run(["redirect", "parque.com", "--to", "https://www.parque.com", ...P]);
  check("redirect : le parking de Porkbun (un ALIAS vers pixie.porkbun.com) répond au domaine nu : refusé, en le nommant, rien d'envoyé", r.code === EXIT.ERROR && r.json?.conflicts?.length === 1 && r.json.conflicts[0].type === "ALIAS" && r.json.conflicts[0].content === "pixie.porkbun.com" && /SETUP\.md#redirect/.test(r.json?.procedure ?? "") && changes().length === 0, r.out);
  reset();
  r = await run(["redirect", "parque.com", "--to", "https://www.parque.com", "--replace", ...P]);
  const forwardSteps = changes().map((s) => s.path.split("/").slice(0, 3).join("/"));
  const added = state.seen.find((s) => s.path.startsWith("/domain/addUrlForward"))?.body ?? {};
  check("... avec --replace : le parking retiré par son identifiant, PUIS un renvoi permanent (301) du seul domaine nu, sans joker, le chemin gardé", r.code === EXIT.OK && forwardSteps.join(",") === "/dns/delete,/domain/addUrlForward" && changes()[0].path.endsWith("/21") && added.subdomain === "" && added.location === "https://www.parque.com" && added.type === "permanent" && added.redirectType === "301" && added.includePath === "yes" && added.wildcard === "no", JSON.stringify({ forwardSteps, added, out: r.out }));
  check("... relu : permanent, vers https://www, créé, ce qui a été remplacé dit ; le www et le reste de la zone intacts ; aucune clé affichée", r.json?.redirection?.permanent === true && /^https:\/\/www\.parque\.com\/?$/.test(r.json.redirection.to) && r.json.created === true && r.json.replaced?.[0]?.id === "21" && state.domains["parque.com"].records.some((x) => x.id === "23") && state.domains["parque.com"].records.some((x) => x.id === "22") && noKey(r), r.out);
  const kept = state.seen.length;
  r = await run(["redirect", "parque.com", "--to", "https://www.parque.com/", ...P]);
  check("la même redirection, déjà en place : inchangée, rien d'envoyé", r.code === EXIT.OK && r.json?.unchanged === true && state.seen.slice(kept).every((s) => !/^\/(?:domain\/addUrlForward|domain\/deleteUrlForward|dns\/delete|dns\/create)/.test(s.path)), r.out);
  reset();
  state.domains["parque.com"].records = state.domains["parque.com"].records.filter((x) => x.id !== "21");
  state.domains["parque.com"].forwards = [{ id: "31", subdomain: "", location: "http://ancien-site.example.net", type: "temporary", redirectType: "302", includePath: "no", wildcard: "yes" }];
  r = await run(["redirect", "parque.com", "--to", "https://www.parque.com", ...P]);
  check("un renvoi du domaine nu qui va ailleurs : jamais remplacé sans accord (décision du 21/11/2026) : refusé, en le nommant, rien d'envoyé", r.code === EXIT.ERROR && r.json?.conflicts?.[0]?.type === "redirection" && r.json.conflicts[0].content === "http://ancien-site.example.net" && /SETUP\.md#redirect$/.test(r.json?.procedure ?? "") && changes().length === 0 && state.domains["parque.com"].forwards[0].id === "31", r.out);
  r = await run(["redirect", "parque.com", "--to", "https://www.parque.com", "--replace", ...P]);
  const replacedSteps = changes().map((s) => s.path.split("/").slice(0, 3).join("/"));
  check("... avec --replace : remplacé (Porkbun n'en change aucun en place : l'ancien retiré, le nouveau ajouté), rendu permanent, sans joker, ce qu'il remplace dit", r.code === EXIT.OK && replacedSteps.join(",") === "/domain/deleteUrlForward,/domain/addUrlForward" && changes()[0].path.endsWith("/31") && state.domains["parque.com"].forwards.length === 1 && state.domains["parque.com"].forwards[0].redirectType === "301" && state.domains["parque.com"].forwards[0].wildcard === "no" && r.json.created === false && r.json.replacedRedirection?.to === "http://ancien-site.example.net", JSON.stringify({ replacedSteps, out: r.out }));
  reset();
  state.domains["parque.com"].records = state.domains["parque.com"].records.filter((x) => x.id !== "21");
  state.domains["parque.com"].forwards = [{ id: "32", subdomain: "", location: "https://www.parque.com", type: "temporary", redirectType: "302", includePath: "yes", wildcard: "yes" }];
  r = await run(["redirect", "parque.com", "--to", "https://www.parque.com", ...P]);
  check("un renvoi vers la même adresse, seulement temporaire et avec joker : remis droit sans rien demander (il ne va pas ailleurs)", r.code === EXIT.OK && state.domains["parque.com"].forwards.length === 1 && state.domains["parque.com"].forwards[0].redirectType === "301" && state.domains["parque.com"].forwards[0].wildcard === "no" && !r.json.replacedRedirection, r.out);
  reset({ scopes: ["read", "domains"] });
  r = await run(["redirect", "parque.com", "--to", "https://www.parque.com", "--replace", ...P]);
  check("une clé sans le droit « dns » : refusée, le droit nommé, la procédure des clés, et le parking toujours là", r.code === EXIT.ERROR && /"dns"/.test(r.json?.error ?? "") && /SETUP\.md#keys/.test(r.json?.procedure ?? "") && state.domains["parque.com"].records.some((x) => x.id === "21"), r.out);
  reset();
  state.domains["parque.com"].records.push({ id: "24", name: "parque.com", type: "A", content: "44.227.65.245", ttl: "600", prio: "0", notes: "" });
  r = await run(["redirect", "parque.com", "--to", "https://www.parque.com", ...P]);
  check("plusieurs choses répondent au domaine nu : toutes nommées, rien d'envoyé", r.code === EXIT.ERROR && r.json?.conflicts?.length === 2 && changes().length === 0, r.out);
  r = await run(["redirect", "ferme.com", "--to", "https://www.ferme.com", ...P]);
  check("un domaine sans accès à l'API : ses mots, la procédure pour l'ouvrir, rien d'envoyé", r.code === EXIT.ERROR && /SETUP\.md#api-access/.test(r.json?.procedure ?? "") && changes().length === 0, r.out);
  for (const [to, label] of [["http://www.parque.com", "une adresse en http"], ["https://www.autre.com", "un autre domaine"], ["https://parque.com", "le domaine lui-même"]]) {
    reset();
    r = await run(["redirect", "parque.com", "--to", to, "--replace", ...P]);
    check(`une redirection vers ${label} : refusée avant que rien soit demandé à Porkbun`, r.code === EXIT.ERROR && state.seen.length === 0, r.out);
  }

  // ── providers, procedure ──────────────────────────────────────────────────────────
  r = await run(["providers"]);
  check("providers: Porkbun names the item of its keys in the vault", r.code === EXIT.OK && (r.json?.providers ?? []).find((p) => p.provider === "porkbun")?.item === "PORKBUN", r.out);
  r = await run(["procedure", "porkbun", "keys"]);
  check("the procedure for the keys: the rights to choose, no purchase, ending with the window, never the conversation", r.code === EXIT.OK && /no purchases/.test(r.json?.text ?? "") && /window/.test(r.json?.text ?? "") && /--name PORKBUN/.test(r.json?.text ?? ""), r.out);
} finally {
  await new Promise((ok) => server.close(ok));
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exitCode = failures ? 1 : 0;
