#!/usr/bin/env node
// test-scaleway-make-key.mjs - Recette of the Scaleway key made by the harness (23/11/2026).
//
//   - the command line: a pinned version, a SHA-256 written for every system /start-hypervibe-code serves, a file
//     whose sum differs refused and never installed, a file already there reused without a download;
//   - the key: the application, a policy for the Projects' lines and one for the organisation's,
//     each scoped on the organisation (Scaleway refuses a rule without a scope), the application's
//     key; a line Scaleway does not know refused BEFORE anything is made; twice finds the same
//     application and policies again;
//   - the module declares it (`make`), and account-keys.mjs passes it on for the European stack.
// No network, no vault: copies in memory. The real sign-in was tried on 23/11/2026 (make-key.mjs).
//
//   node tests/test-scaleway-make-key.mjs

import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
const mk = await load("scripts/host/providers/scaleway/make-key.mjs");
const scw = await load("scripts/host/providers/scaleway/index.mjs");

let checks = 0;
let failures = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).slice(0, 300)})` : ""}`);
}

const WORK = mkdtempSync(join(tmpdir(), "hv-make-key-"));
try {
  console.log("── La ligne de commande de Scaleway ──");
  const systems = [["win32", "x64"], ["win32", "arm64"], ["darwin", "x64"], ["darwin", "arm64"], ["linux", "x64"], ["linux", "arm64"]];
  const assets = systems.map(([p, a]) => mk.cliAsset(p, a));
  check("a file and a SHA-256 for every system /start-hypervibe-code serves (Windows, macOS, Linux; x64 and arm64)", assets.every((x) => x && /^[0-9a-f]{64}$/.test(x.sha256)), JSON.stringify(assets.map((x) => x?.key)));
  check("... from Scaleway's own releases, at the pinned version", assets.every((x) => x.url === `https://github.com/scaleway/scaleway-cli/releases/download/v${mk.CLI.version}/${x.name}`) && assets[0].name.endsWith(".exe") && !assets[2].name.endsWith(".exe"));
  check("a system it is not published for: none, never a guess", mk.cliAsset("freebsd", "x64") === null && mk.cliAsset("win32", "ia32") === null);

  const bytes = Buffer.from("le binaire de recette");
  const asset = { key: "test", name: "scw-test", sha256: createHash("sha256").update(bytes).digest("hex"), url: "https://example.invalid/scw" };
  let downloads = 0;
  const fetchOk = async () => { downloads += 1; return new Response(bytes, { status: 200 }); };
  const fetchBad = async () => new Response(Buffer.from("un autre fichier"), { status: 200 });
  let refused = null;
  try {
    await mk.ensureCli({ home: WORK, fetchImpl: fetchBad, platform: "linux", asset });
  } catch (e) {
    refused = e;
  }
  check("a file whose SHA-256 is not the one written: refused, and nothing installed", refused && /not the one Scaleway published/.test(refused.message) && !existsSync(join(WORK, ".hypervibe", "bin", "scw")), refused?.message);
  const first = await mk.ensureCli({ home: WORK, fetchImpl: fetchOk, platform: "linux", asset });
  check("the right file: installed in ~/.hypervibe/bin", first.installed === true && existsSync(first.path) && first.path.endsWith(join(".hypervibe", "bin", "scw")), JSON.stringify(first));
  const again = await mk.ensureCli({ home: WORK, fetchImpl: fetchOk, platform: "linux", asset });
  check("... and found again next time, with the same sum, without downloading it again", again.installed === false && downloads === 1);

  check("the command line's configuration is read field by field", JSON.stringify(mk.readConfig('access_key: SCWXXXX\nsecret_key: "abc"\ndefault_organization_id: org-1\n')) === JSON.stringify({ access_key: "SCWXXXX", secret_key: "abc", default_organization_id: "org-1" }));

  console.log("\n── La clé, faite avec la clé de la connexion ──");
  function fakeAccount({ apps = [], policies = [] } = {}) {
    const calls = [];
    const state = { apps: [...apps], policies: [...policies], keys: [] };
    return {
      calls,
      state,
      findApplication: async (_o, name) => state.apps.find((a) => a.name === name) ?? null,
      createApplication: async (_o, name) => { calls.push(["createApplication", name]); const a = { id: `app-${state.apps.length + 1}`, name }; state.apps.push(a); return a; },
      findPolicy: async (_o, name) => state.policies.find((p) => p.name === name) ?? null,
      createPolicy: async (p) => { calls.push(["createPolicy", p.name, p.rules]); state.policies.push({ id: `pol-${state.policies.length + 1}`, name: p.name, application_id: p.applicationId, rules: p.rules }); },
      attachPolicy: async (id, app) => { calls.push(["attachPolicy", id, app]); },
      rulesOf: async (id) => state.policies.find((p) => p.id === id)?.rules ?? [],
      setRules: async (id, rules) => { calls.push(["setRules", id, rules]); const p = state.policies.find((x) => x.id === id); if (p) p.rules = rules; },
      listApplications: async () => state.apps,
      keyExpiry: async () => "2027-11-23T00:00:00Z",
      createKey: async (k) => { calls.push(["createKey", k.applicationId]); state.keys.push(k); return { accessKey: "SCWNEWKEY0000000000", secretKey: "secret-de-recette", expiresAt: k.expiresAt }; },
      deleteKey: async (k) => { calls.push(["deleteKey", k]); },
      listKeys: async () => state.listed ?? [],
    };
  }
  const scopes = { ContainersFullAccess: "projects", ServerlessJobsFullAccess: "projects", IAMManager: "organization", ProjectManager: "organization" };
  const rights = ["ContainersFullAccess", "ServerlessJobsFullAccess", "ProjectManager", "IAMManager"];
  const api = fakeAccount();
  const made = await mk.makeApplicationKey({ api, organizationId: "org-1", defaultProjectId: "proj-1", rights, scopes });
  const pols = api.calls.filter((c) => c[0] === "createPolicy");
  check("the application hypervibe, made", api.calls.some((c) => c[0] === "createApplication" && c[1] === "hypervibe"));
  check("two policies: the Projects' lines, then the organisation's", pols.length === 2 && pols[0][1] === "hypervibe-ressources" && JSON.stringify(pols[0][2][0].permission_set_names) === JSON.stringify(["ContainersFullAccess", "ServerlessJobsFullAccess"]) && pols[1][1] === "hypervibe-organisation" && JSON.stringify(pols[1][2][0].permission_set_names) === JSON.stringify(["ProjectManager", "IAMManager"]), JSON.stringify(pols));
  check("... each scoped on the organisation (a rule without a scope is refused by Scaleway)", pols.every((p) => p[2][0].organization_id === "org-1"));
  check("the application's key, with the organisation's longest expiry, its secret handed back once", made.accessKey === "SCWNEWKEY0000000000" && made.secretKey === "secret-de-recette" && made.expiresAt === "2027-11-23T00:00:00Z" && made.applicationId === "app-1");
  await made.takeBack();
  check("a key made and not filed can be taken back", api.calls.some((c) => c[0] === "deleteKey" && c[1] === "SCWNEWKEY0000000000"));

  const api2 = fakeAccount();
  let unknown = null;
  try {
    await mk.makeApplicationKey({ api: api2, organizationId: "org-1", defaultProjectId: "proj-1", rights: [...rights, "UneLigneInventee"], scopes });
  } catch (e) {
    unknown = e;
  }
  check("a line Scaleway does not know: refused before anything is made", unknown && /UneLigneInventee/.test(unknown.message) && api2.calls.length === 0, unknown?.message);

  const api3 = fakeAccount({ apps: [{ id: "app-9", name: "hypervibe" }], policies: [{ id: "pol-9", name: "hypervibe-ressources", application_id: "app-old" }] });
  const twice = await mk.makeApplicationKey({ api: api3, organizationId: "org-1", defaultProjectId: "proj-1", rights, scopes });
  check("twice: the application and the policy found again, attached and set to the stack's lines", !api3.calls.some((c) => c[0] === "createApplication") && api3.calls.some((c) => c[0] === "attachPolicy" && c[1] === "pol-9" && c[2] === "app-9") && api3.calls.some((c) => c[0] === "setRules" && c[1] === "pol-9") && twice.reused.length === 2, JSON.stringify(api3.calls));

  // ── --refresh-rules (27/11/2026, decision of the author): the vault's key given the stack's lines of
  // today through the person's sign-in. Nothing made, nothing filed, the sign-in's key deleted. ──
  console.log("\n── La clé du coffre reçoit les lignes qui lui manquent (--refresh-rules) ──");
  {
    const lines = [...rights, "TransactionalEmailFullAccess"];
    const wide = { ...scopes, TransactionalEmailFullAccess: "projects" };
    const old = fakeAccount({ apps: [{ id: "app-9", name: "hypervibe" }], policies: [{ id: "pol-r", name: "hypervibe-ressources", application_id: "app-9" }, { id: "pol-o", name: "hypervibe-organisation", application_id: "app-9" }] });
    old.state.listed = [{ access_key: "SCWVAULTKEY000000001", application_id: "app-9" }];
    const done = await mk.refreshApplicationRules({ api: old, organizationId: "org-1", accessKey: "SCWVAULTKEY000000001", rights: lines, scopes: wide });
    const set = old.calls.filter((c) => c[0] === "setRules");
    check("the policies of the application that bears the vault's key are given today's lines, the new one with the Projects' ones", set.length === 2 && set[0][1] === "pol-r" && set[0][2][0].permission_set_names.includes("TransactionalEmailFullAccess") && set.every((c) => c[2][0].organization_id === "org-1") && done.policies.every((x) => x.state === "updated"), JSON.stringify(old.calls));
    check("... and no key is made, none deleted, no application made", !old.calls.some((c) => ["createKey", "deleteKey", "createApplication"].includes(c[0])), JSON.stringify(old.calls));
    const missing = fakeAccount({ apps: [{ id: "app-9", name: "hypervibe" }], policies: [{ id: "pol-r", name: "hypervibe-ressources", application_id: "app-9" }] });
    missing.state.listed = [{ access_key: "SCWVAULTKEY000000001", application_id: "app-9" }];
    const again = await mk.refreshApplicationRules({ api: missing, organizationId: "org-1", accessKey: "SCWVAULTKEY000000001", rights: lines, scopes: wide });
    check("a policy that is missing is made, for the vault key's application", again.policies.some((x) => x.name === "hypervibe-organisation" && x.state === "created") && missing.calls.some((c) => c[0] === "createPolicy" && c[1] === "hypervibe-organisation"));
    const theirs = fakeAccount({ policies: [{ id: "pol-r", name: "hypervibe-ressources", application_id: "app-autre" }] });
    theirs.state.listed = [{ access_key: "SCWVAULTKEY000000001", application_id: "app-9" }];
    const refusals = [];
    for (const [label, api, accessKey, extra] of [
      ["another application's policy", theirs, "SCWVAULTKEY000000001", {}],
      ["a vault key borne by a person", Object.assign(fakeAccount(), { listKeys: async () => [{ access_key: "SCWVAULTKEY000000001", user_id: "u-1" }] }), "SCWVAULTKEY000000001", {}],
      ["a vault key the organisation does not have", fakeAccount(), "SCWVAULTKEY000000001", {}],
      ["a line Scaleway does not know", old, "SCWVAULTKEY000000001", { rights: [...lines, "UneLigneInventee"] }],
    ]) {
      const before = api.calls.length;
      let e = null;
      try {
        await mk.refreshApplicationRules({ api, organizationId: "org-1", accessKey, rights: lines, scopes: wide, ...extra });
      } catch (x) {
        e = x;
      }
      if (!e || api.calls.slice(before).some((c) => ["setRules", "createPolicy", "attachPolicy", "createKey"].includes(c[0]))) refusals.push(label);
    }
    check("refused, and nothing written: another application's policy, a person's key, a key of another account, an unknown line", refusals.length === 0, refusals.join(", "));

    // The whole gesture, without a network: the sign-in's key always deleted, the vault never written.
    const vaultCalls = [];
    const vaultOf = (held) => ({ getSecret: (item, field) => { vaultCalls.push(["get", item, field]); if (!held) throw Object.assign(new Error("absent"), { code: 4 }); return "SCWVAULTKEY000000001"; }, putItem: () => vaultCalls.push(["put"]) });
    const said = [];
    const out = (o, code) => (said.push({ o, code }), { o, code });
    const deleted = [];
    const deps = (api) => ({ ensureCli: async () => ({ version: "x", installed: false, path: "scw" }), signIn: async () => {}, login: { access_key: "SCWSIGNIN0000000001", secret_key: "s", default_organization_id: "org-1" }, api, scopesOf: async () => wide, deleteSignInKey: async (l) => (deleted.push(l.access_key), { status: 204 }) });
    const ok = fakeAccount({ apps: [{ id: "app-9", name: "hypervibe" }], policies: [{ id: "pol-r", name: "hypervibe-ressources", application_id: "app-9" }, { id: "pol-o", name: "hypervibe-organisation", application_id: "app-9" }] });
    ok.state.listed = [{ access_key: "SCWVAULTKEY000000001", application_id: "app-9" }];
    let r = await mk.refreshRules({ vault: vaultOf(true), entry: { rights: lines }, fields: { accessKeyId: "access_key_id", secretKey: "secret_access_key" }, vaultItem: "SCALEWAY", out, deps: deps(ok) });
    check("--refresh-rules: exit 0, the policies said, the vault read for the key's access key only and never written, the sign-in's key deleted", r.code === 0 && r.o.updated === true && r.o.signInKey === "deleted" && deleted.includes("SCWSIGNIN0000000001") && !vaultCalls.some((c) => c[0] === "put") && vaultCalls.every((c) => c[2] === "access_key_id"), JSON.stringify(r));
    r = await mk.refreshRules({ vault: vaultOf(true), entry: { rights: lines }, fields: {}, vaultItem: "SCALEWAY", out, deps: deps(theirs) });
    check("... a refusal: exit 1 with its reason and the recipe by hand, the sign-in's key deleted all the same", r.code === 1 && /another application/.test(r.o.reason) && /SETUP\.md#rights$/.test(r.o.byHand) && r.o.signInKey === "deleted", JSON.stringify(r));
    const signIns = deleted.length;
    r = await mk.refreshRules({ vault: vaultOf(false), entry: { rights: lines }, fields: {}, vaultItem: "SCALEWAY", out, deps: deps(ok) });
    check("... no key in the vault: exit 4, nobody asked to sign in", r.code === 4 && r.o.absent === true && deleted.length === signIns, JSON.stringify(r));
  }

  // ── The rules of a policy that exists are completed, never replaced: a PUT of the stack's lines
  // alone took away what the person, or another stack's module, had added there. ──
  console.log("\n── Les droits déjà là restent (--refresh-rules, et une politique réutilisée) ──");
  {
    const held = () => [
      { id: "rule-1", permission_set_names: ["ContainersFullAccess", "DomainsDNSFullAccess"], permission_sets_scope_type: "projects", organization_id: "org-1", condition: "" },
      { id: "rule-2", permission_set_names: ["ObjectStorageReadOnly"], permission_sets_scope_type: "projects", project_ids: ["p-1"], condition: "request.ip == '192.0.2.1'" },
    ];
    const policies = () => [{ id: "pol-r", name: "hypervibe-ressources", application_id: "app-9", rules: held() }, { id: "pol-o", name: "hypervibe-organisation", application_id: "app-9", rules: [{ id: "rule-3", permission_set_names: ["ProjectManager", "IAMManager", "BillingReadOnly"], organization_id: "org-1" }] }];
    const names = (rules) => rules.flatMap((r) => r.permission_set_names);
    const right = (rules) => ["ContainersFullAccess", "DomainsDNSFullAccess", "ServerlessJobsFullAccess"].every((n) => rules.some((r) => r.organization_id === "org-1" && !r.project_ids && !r.condition && r.permission_set_names.includes(n))) && rules.some((r) => JSON.stringify(r.project_ids) === '["p-1"]' && r.organization_id === undefined && /192\.0\.2\.1/.test(r.condition) && JSON.stringify(r.permission_set_names) === '["ObjectStorageReadOnly"]') && rules.every((r) => r.id === undefined) && new Set(names(rules)).size === names(rules).length;
    for (const [label, gesture] of [
      ["--refresh-rules", (api) => mk.refreshApplicationRules({ api, organizationId: "org-1", accessKey: "SCWVAULTKEY000000001", rights, scopes })],
      ["une politique réutilisée quand la clé est faite", (api) => mk.makeApplicationKey({ api, organizationId: "org-1", defaultProjectId: "proj-1", rights, scopes })],
    ]) {
      const api = fakeAccount({ apps: [{ id: "app-9", name: "hypervibe" }], policies: policies() });
      api.state.listed = [{ access_key: "SCWVAULTKEY000000001", application_id: "app-9" }];
      await gesture(api);
      const set = api.calls.filter((c) => c[0] === "setRules");
      check(`${label} : les droits déjà là et ceux de la pile réunis, une règle limitée à un Project et sa condition gardées telles quelles`, right(api.state.policies[0].rules), JSON.stringify(api.state.policies[0].rules));
      check("... une politique à qui rien ne manque n'est pas réécrite, et garde ce qu'elle avait en plus", !set.some((c) => c[1] === "pol-o") && names(api.state.policies[1].rules).includes("BillingReadOnly"), JSON.stringify(set));
      const blind = fakeAccount({ apps: [{ id: "app-9", name: "hypervibe" }], policies: policies() });
      blind.state.listed = api.state.listed;
      blind.rulesOf = async () => { throw Object.assign(new Error("503"), { status: 503 }); };
      const e = await gesture(blind).then(() => null, (x) => x);
      check("... des droits illisibles : on s'arrête, rien n'est remplacé, aucune clé n'est faite", e && !blind.calls.some((c) => ["setRules", "createKey", "createPolicy"].includes(c[0])), JSON.stringify(blind.calls));
    }
  }

  // ── A key the provider refuses is made again (--renew), and only that one. ──
  console.log("\n── Une clé refusée par Scaleway se refait (--renew) ──");
  {
    const OLD = { access_key_id: "SCWOLDKEY00000000001", secret_access_key: "ancien-secret", application_id: "app-9" };
    const NEW = { access_key_id: "SCWNEWKEY0000000000", secret_access_key: "secret-de-recette", application_id: "app-9" };
    const refusal = (status) => async () => { throw Object.assign(new Error(`answered ${status}`), { status, ...(status === 403 ? { permission: true } : {}) }); };
    const fields = { accessKeyId: "access_key_id", secretKey: "secret_access_key", principal: "application_id" };
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    /** One run of the gesture on a vault and an account in memory. */
    const play = async ({ renew = true, held = OLD, getCode = null, old = refusal(401), fresh = async () => ({}), put = null, app = "app-9", login = {} } = {}) => {
      const log = [];
      const store = held ? { ...held } : {};
      const vault = {
        getSecret: (_i, field) => {
          if (getCode) throw Object.assign(new Error("coffre"), { code: getCode });
          if (!(field in store)) throw Object.assign(new Error("absent"), { code: held ? 5 : 4 });
          return store[field];
        },
        putItem: (_i, list) => {
          log.push("put");
          if (put) return put(store, list, log.filter((x) => x === "put").length);
          for (const f of list) store[f.name] = f.value;
        },
      };
      const api = fakeAccount({ apps: [{ id: app, name: "hypervibe" }] });
      api.state.listed = [{ access_key: OLD.access_key_id, application_id: "app-9" }];
      if (app !== "app-9") api.state.listed = [];
      const making = api.createKey;
      api.createKey = async (k) => { log.push("createKey"); return making(k); };
      const removing = api.deleteKey;
      api.deleteKey = async (k) => { log.push(`delete ${k}`); return removing(k); };
      const deps = {
        ensureCli: async () => ({ version: "x", installed: false, path: "scw" }),
        signIn: async () => { log.push("signIn"); },
        login: { access_key: "SCWSIGNIN0000000001", secret_key: "s", default_organization_id: "org-1", default_project_id: "proj-1", ...login },
        api,
        scopesOf: async () => scopes,
        deleteSignInKey: async () => (log.push("signOut"), { status: 204 }),
        account: ({ accessKeyId }) => ({ identity: async () => { log.push(accessKeyId === OLD.access_key_id ? "try old" : "try new"); return accessKeyId === OLD.access_key_id ? old() : fresh(); } }),
        verifyDelays: [0, 0],
      };
      const said = [];
      const out = (o, code) => (said.push({ o, code }), { o, code });
      const r = await mk.makeKey({ vault, entry: { rights }, fields, vaultItem: "SCALEWAY", service: "Scaleway", renew, out, deps });
      return { ...r, log, store, api, text: JSON.stringify(said) };
    };
    let r = await play();
    check("refusée pour de vrai (401) : une nouvelle clé, pour la même application, au coffre sous les mêmes champs, code 0", r.code === 0 && r.o.made === true && r.o.renewed === true && r.o.expiresAt === "2027-11-23T00:00:00Z" && same(r.store, NEW), JSON.stringify([r.o, r.store]));
    check("... dans cet ordre : l'ancienne essayée avant la connexion, la nouvelle essayée AVANT d'être écrite, l'ancienne retirée chez Scaleway après, la clé de la connexion toujours supprimée", same(r.log, ["try old", "signIn", "createKey", "try new", "put", `delete ${OLD.access_key_id}`, "signOut"]), r.log.join(", "));
    check("... aucune valeur secrète dans ce qu'elle dit", !/ancien-secret|secret-de-recette/.test(r.text), r.text);
    for (const [label, over, code, seen] of [
      ["acceptée par Scaleway : code 9, rien de fait", { old: async () => ({}) }, 9, (o) => o.already === true && o.refused === undefined],
      ["qui ouvre le compte sans en avoir les droits (403) : code 9, les droits se complètent", { old: refusal(403) }, 9, (o) => o.already === true && /refresh-rules/.test(o.reason)],
      ["un réseau en panne : code 1, non vérifiée, rien de fait", { old: async () => { throw new Error("ECONNRESET"); } }, 1, (o) => o.unverified === true],
      ["une erreur 503 de Scaleway : pareil", { old: refusal(503) }, 1, (o) => o.unverified === true],
      ["un coffre muet (code 1) : code 1, rien de fait", { getCode: 1 }, 1, (o) => !o.already && !o.absent],
      ["un coffre fermé entre-temps : code 2", { getCode: 2 }, 2, (o) => o.vault === "locked"],
      ["une session finie : code 3", { getCode: 3 }, 3, (o) => o.vault === "expired"],
      ["aucune clé au coffre : code 4, elle est à faire, pas à refaire", { held: null }, 4, (o) => o.absent === true],
    ]) {
      r = await play(over);
      check(`--renew, ${label}`, r.code === code && r.o.made === false && seen(r.o) && !r.log.some((x) => ["signIn", "put", "createKey"].includes(x)), JSON.stringify([r.o, r.code, r.log]));
    }
    r = await play({ fresh: refusal(401) });
    check("la nouvelle clé n'ouvre pas le compte : le coffre n'est pas touché, elle est reprise, code 1", r.code === 1 && r.o.made === false && same(r.store, OLD) && !r.log.includes("put") && r.log.includes(`delete ${NEW.access_key_id}`) && !r.log.includes(`delete ${OLD.access_key_id}`) && r.log.at(-1) === "signOut", JSON.stringify([r.o, r.log]));
    r = await play({ put: () => { throw Object.assign(new Error("écriture refusée"), { code: 1 }); } });
    check("le coffre refuse l'écriture : l'ancienne valeur y est toujours, la nouvelle clé reprise, l'ancienne laissée chez Scaleway", r.code === 1 && same(r.store, OLD) && r.log.includes(`delete ${NEW.access_key_id}`) && !r.log.includes(`delete ${OLD.access_key_id}`), JSON.stringify([r.o, r.log]));
    r = await play({ put: (store, list, n) => { if (n === 1) store.access_key_id = "a-moitie"; else for (const f of list) store[f.name] = f.value; } });
    check("une écriture à moitié faite : l'ancienne clé est remise au coffre, entière", r.code === 1 && same(r.store, OLD) && r.log.includes(`delete ${NEW.access_key_id}`), JSON.stringify([r.o, r.store, r.log]));
    r = await play({ put: (store, list) => { for (const f of list) store[f.name] = f.value; throw Object.assign(new Error("sans réponse"), { code: 1 }); } });
    check("une écriture faite malgré une erreur : relue, la nouvelle clé est bien là, code 0", r.code === 0 && same(r.store, NEW) && !r.log.includes(`delete ${NEW.access_key_id}`), JSON.stringify([r.o, r.log]));
    r = await play({ app: "app-dun-autre-compte" });
    check("connexion à un autre compte que celui de la clé du coffre : arrêt avant de rien faire, coffre intact", r.code === 1 && /account/.test(r.o.reason) && same(r.store, OLD) && !r.log.includes("createKey") && r.log.at(-1) === "signOut", JSON.stringify([r.o, r.log]));

    r = await play({ renew: false });
    check("sans --renew, une clé refusée : code 9 toujours, mais il le dit et nomme --renew", r.code === 9 && r.o.already === true && r.o.refused === true && /--renew/.test(r.o.reason) && !r.log.includes("signIn"), JSON.stringify(r.o));
    r = await play({ renew: false, old: async () => ({}) });
    check("... une clé acceptée : code 9, à valider", r.code === 9 && r.o.already === true && r.o.refused === undefined, JSON.stringify(r.o));
    r = await play({ renew: false, getCode: 1 });
    check("... un coffre qui n'a pas répondu n'est jamais « aucune clé » : code 1, personne n'est connecté, rien n'est écrit", r.code === 1 && r.o.made === false && r.log.length === 0, JSON.stringify([r.o, r.log]));
    for (const [label, over] of [["l'élément absent (4)", { held: null }], ["le champ absent (5)", { held: { application_id: "app-9" } }]]) {
      r = await play({ renew: false, ...over });
      check(`... ${label} : la clé est faite`, r.code === 0 && r.o.made === true && r.store.secret_access_key === NEW.secret_access_key, JSON.stringify([r.o, r.log]));
    }
    const said = await mk.refreshRules({ vault: { getSecret: () => { throw Object.assign(new Error("muet"), { code: 1 }); } }, entry: { rights }, fields, vaultItem: "SCALEWAY", out: (o, code) => ({ o, code }), deps: {} });
    check("--refresh-rules, un coffre muet n'est pas une clé absente : code 1", said.code === 1 && said.o.absent === undefined, JSON.stringify(said));
  }

  console.log("\n── Le module le déclare, account-keys le transmet ──");
  {
    // A vault's tool that did not answer is said before the closed vault, never as one to open.
    const source = readFileSync(join(ROOT, "scripts/host/providers/scaleway/make-key.mjs"), "utf8");
    const mute = source.indexOf('if (state === "unresponsive") out({ made: false, reason: "the vault\'s tool did not answer in time: the vault is not closed, do not open it again');
    check("a vault's tool that does not answer: said as such (exit 1), before the closed vault (2 or 3), and never to be opened again", mute > 0 && mute < source.indexOf('if (state !== "unlocked") out(') && /vault: state \}, 1\);/.test(source.slice(mute, mute + 320)));
  }
  check("the module's key says it is made by make-key.mjs", scw.meta.secret.make?.script === "scripts/host/providers/scaleway/make-key.mjs" && existsSync(join(ROOT, scw.meta.secret.make.script)));
  const maison = mkdtempSync(join(tmpdir(), "hv-make-key-home-"));
  const env = { ...process.env, USERPROFILE: maison, HOME: maison };
  spawnSync(process.execPath, [join(ROOT, "scripts", "stack", "preset.mjs"), "apply", "euro"], { env, encoding: "utf8" });
  const r = spawnSync(process.execPath, [join(ROOT, "scripts", "stack", "account-keys.mjs"), "--no-project", "--item", "SCALEWAY"], { env, encoding: "utf8" });
  let key = null;
  try {
    key = JSON.parse(r.stdout).keys.find((k) => k.item === "SCALEWAY");
  } catch {
    key = null;
  }
  check("on the European stack, the Scaleway key comes with its `make`, and every module's lines", key?.make?.script === scw.meta.secret.make.script && key.rights.includes("IAMManager") && key.rights.includes("ContainersFullAccess"), r.stdout.slice(0, 300) || r.stderr.slice(0, 300));
  check("... and with its `refresh`: the same script, --refresh-rules, for a key the vault holds already (27/11/2026)", key?.refresh?.script === scw.meta.secret.make.script && JSON.stringify(key.refresh.args) === JSON.stringify(["--refresh-rules"]) && /no new key/.test(key.refresh.says ?? ""), JSON.stringify(key?.refresh));
  check("... et avec son `renew` : le même script, --renew, pour une clé que Scaleway refuse", key?.renew?.script === scw.meta.secret.make.script && JSON.stringify(key.renew.args) === JSON.stringify(["--renew"]) && Boolean(key.renew.says), JSON.stringify(key?.renew));
  rmSync(maison, { recursive: true, force: true });
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

// The stack's common sheet says the `refresh` too (decision of the author, 30/11/2026): written first in
// the administrator's /start (lot 1 Enterprise), now in the sheet every /start follows.
{
  const { readFileSync: readSheet } = await import("node:fs");
  const sheet = readSheet(join(ROOT, "scripts", "stack", "START.md"), "utf8");
  check("la fiche commune de la pile dit quoi faire d'une clé à compléter qui a un `refresh` : la lancer au premier plan, ses sorties lues, rien de refait ni de rangé", /`to-complete` and its composition carries a `refresh`/.test(sheet) && sheet.includes('<refresh.script>" <refresh.args> --item <item>') && /Exit 0 \(`updated: true`\)/.test(sheet) && /exit 4 → the vault holds no such key/.test(sheet));
}

console.log(`\n${checks - failures}/${checks} checks`);
if (failures) process.exit(1);
