#!/usr/bin/env node
// test-db-postgres.mjs - Recette of the PostgreSQL database module (scripts/db/providers/postgres):
// a database reached by its connection alone, and the `scaleway` preset, against a fake of
// Scaleway's account and Serverless SQL APIs (fixtures) and a PostgreSQL server that lives in
// memory. The eight rules of scripts/db/contract.mjs, on this module. No network, no vault.
//
//   node tests/test-db-postgres.mjs

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...p) => pathToFileURL(join(ROOT, "scripts", ...p)).href;
const { assertModule, EXIT } = await import(at("stack", "contract.mjs"));
const contract = await import(at("db", "contract.mjs"));
const facade = await import(at("db", "db.mjs"));
const pgModule = await import(at("db", "providers", "postgres", "index.mjs"));
const { fakeScalewayAccount } = await import(at("..", "tests", "fixtures", "fake-scaleway-account.mjs"));
const { fakeScalewaySql } = await import(at("..", "tests", "fixtures", "fake-scaleway-sql.mjs"));
const { fakePg } = await import(at("..", "tests", "fixtures", "fake-pg.mjs"));

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 240)})`}`);
}
async function thrown(fn) {
  try {
    await fn();
    return null;
  } catch (e) {
    return e;
  }
}
function project() {
  const dir = mkdtempSync(join(tmpdir(), "hv-db-postgres-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "essai", version: "0.0.0" }));
  return dir;
}
const local = facade.DELIVERS_LOCALLY;

/** A Scaleway account with the right key, and the fake of its two APIs. */
function scaleway({ sqlRights = true, rights = ["iam", "projects"] } = {}) {
  const account = fakeScalewayAccount({ caller: { rights } });
  const sql = fakeScalewaySql({ account, sqlRights });
  sql.readyAfter = 1;
  const key = { accessKeyId: account.callerKey.accessKeyId, secretKey: account.callerKey.secretAccessKey };
  return { account, sql, key };
}
const open = (s, dir, { credential } = {}) =>
  facade.openDb({ projectDir: dir, module: pgModule, options: { preset: "scaleway" }, credential: () => credential ?? s.key, fetchImpl: s.sql.fetch });
const cli = (s, dir, argv, { credential } = {}) =>
  facade.runCli([...argv, "--project-dir", dir], { module: pgModule, options: { preset: "scaleway" }, credential: () => credential ?? s.key, fetchImpl: s.sql.fetch });

console.log("── Le module tient le contrat, avec et sans preset ──");
{
  pgModule.configure({ options: {} });
  check("sans preset : tous les verbes, requis, optionnels et communs", assertModule(pgModule, contract.MANAGEMENT).length === 0, assertModule(pgModule, contract.MANAGEMENT).join(" | "));
  pgModule.configure({ options: { preset: "scaleway" } });
  check("avec le preset scaleway : idem", assertModule(pgModule, contract.MANAGEMENT).length === 0, assertModule(pgModule, contract.MANAGEMENT).join(" | "));
  const r = pgModule.residencies();
  check("scaleway : une seule residence, Paris, dans l'UE, par defaut", r.length === 1 && r[0].id === "fr-par" && r[0].eu === true && r[0].default === true);
  const cap = pgModule.limits();
  check("scaleway : des plafonds dates, la veille apres 5 min, et un PRIX au lieu d'un plafond de calcul", /^\d{4}-\d{2}-\d{2}$/.test(cap.checkedOn) && cap.idleAfterSeconds === 300 && cap.perDatabase.computeHours === null && cap.price?.currency === "EUR");
  check("le prix d'une heure d'eveil est celui du catalogue par seconde, fois 3600", Math.abs(cap.price.perAwakeHour - cap.price.perVcpuSecond * 3600) < 1e-9);
  check("scaleway : pas de copies, dit comme tel", cap.perDatabase.copies === 0 && typeof pgModule.createCopy !== "function" && /#copies$/.test(pgModule.meta.unsupported.createCopy));
  const d = pgModule.driver();
  check("le pilote d'un projet (pg) et ses fichiers clients sont livres par le module", d.packages.includes("pg") && existsSync(join(ROOT, d.clientFile)) && d.orm === "drizzle-orm/node-postgres");
  check("les fichiers clients n'importent aucun pilote de fournisseur", [d.clientFile].every((f) => !/neon|supabase|scaleway/i.test(readFileSync(join(ROOT, f), "utf8"))));
  check("le module emet ses connexions (un script ne la demande qu'une fois)", pgModule.meta.issuesConnections === true);
  pgModule.configure({ options: { preset: "lune" } });
  check("un preset inconnu : dit, jamais ignore", (await thrown(() => pgModule.residencies()))?.message?.includes("Unknown preset"));
}

console.log("\n── Sans preset : une base jointe par sa seule connexion ──");
{
  const dir = project();
  const db = await facade.openDb({ projectDir: dir, module: pgModule, options: {}, fetchImpl: () => Promise.reject(new Error("aucun appel reseau attendu")) });
  const st = await pgModule.status();
  check("status : « unmanaged », pas une cle a demander", st.signedIn === false && st.reason === "unmanaged" && contract.STATUS_REASONS.includes("unmanaged"));
  const e = await thrown(() => facade.create(db, "vitrine", { residency: "fr-par" }));
  check("creer : non pris en charge (6), avec la procedure a la main", e?.code === EXIT.UNSUPPORTED && /SETUP\.md#bring-your-own$/.test(e.procedure));
  check("aucune cle demandee : aucune n'est declaree", facade.requirementsOf(db).credential === null && pgModule.requirements().secrets.length === 0);
  check("n'importe quel hote PostgreSQL est le sien", pgModule.ownsHost("db.exemple.fr") === true);
  const inv = await facade.inventory(db, { project: "vitrine", env: {} });
  check("l'inventaire le dit (checked: false), au lieu de conclure « aucune base »", inv.checked === false && /cannot do/.test(inv.reason ?? ""));
  const pg = await fakePg({ auth: "scram" });
  writeFileSync(join(dir, ".env"), `DATABASE_URL=${pg.url()}\n`);
  const r = await facade.runCli(["check", "--project-dir", dir], { module: pgModule, options: {} });
  check("check : la base repond, par le client du harnais, sans rien installer", r.code === 0 && r.out.ok === true && r.out.host === "127.0.0.1", JSON.stringify(r.out));
  check("... et la chaine ne sort pas", !JSON.stringify(r.out).includes(pg.password));
  await pg.close();
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Regle 1 : la residence ne se perd jamais ──");
{
  const s = scaleway();
  const dir = project();
  const db = await open(s, dir);
  const made = await facade.create(db, "vitrine", { residency: "fr-par" });
  check("creee a Paris, et le dit", made.created && made.database.residency === "fr-par" && made.residencyOk && made.euResident === true);
  const manifest = existsSync(join(dir, ".hypervibe", "resources.json")) ? readFileSync(join(dir, ".hypervibe", "resources.json"), "utf8") : "";
  check("la residence et l'hote sont inscrits au manifeste, sous le genre neutre", /db-database/.test(manifest) && /fr-par/.test(manifest) && manifest.includes(made.database.id) && /"provider": ?"postgres"/.test(manifest), manifest.slice(0, 300));
  const before = s.sql.databases.size;
  const e = await thrown(() => facade.create(db, "autre", { residency: "nl-ams" }));
  check("une residence que le fournisseur n'a pas pour ce service : refus (6), rien n'est cree", e?.code === EXIT.UNSUPPORTED && s.sql.databases.size === before);
  s.sql.createsIn = "nl-ams";
  const e2 = await thrown(() => facade.create(db, "ailleurs", { residency: "fr-par" }));
  check("creee AILLEURS que demande : une erreur, dite, jamais un succes", e2?.code === EXIT.ERROR && /nl-ams/.test(e2.message));
  s.sql.createsIn = null;
  check("le registre de confidentialite suit la residence reelle", pgModule.subprocessor({ residency: "fr-par" }).euResident === true && pgModule.subprocessor({}).euResident === false);
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Une base, son porteur et ses droits (regle 7) ──");
{
  const s = scaleway();
  const dir = project();
  const db = await open(s, dir);
  s.sql.readyAfter = 2;
  // The rights on a Project just created reach the database API a moment later (live, 23/09/2026).
  s.sql.forbidReads = 2;
  s.sql.forbidCreates = 1;
  const made = await facade.create(db, "vitrine", { residency: "fr-par" });
  check("un refus passager, a la creation dans un projet neuf puis a la lecture, est attendu : une seule base, prete", made.created === true && s.sql.databases.size === 1 && s.sql.databases.get(made.database.id)?.status === "ready");
  const scope = [...s.account.projects.values()].find((p) => p.name === "hypervibe-vitrine");
  check("un projet Scaleway pour le projet, hypervibe-<nom> (celui du stockage)", Boolean(scope));
  const base = s.sql.databases.get(made.database.id);
  check("la base est dans CE projet, calcul minimum a zero, plafond borne", base?.project_id === scope?.id && base.cpu_min === 0 && base.cpu_max === 4);
  check("attendue jusqu'a ce qu'elle soit prete", base.status === "ready" || base.pending <= 0);
  const app = [...s.account.applications.values()].find((a) => a.name === "hypervibe-vitrine-db");
  const policy = [...s.account.policies.values()].find((p) => p.name === "hypervibe-vitrine-db");
  check("la connexion est portee par une application a elle", Boolean(app) && policy?.application_id === app.id);
  const rules = policy?.rules ?? [];
  check("ses droits : tables et donnees, dans le seul projet de la base (ni gestion, ni autre projet)", rules.length === 1 && JSON.stringify(rules[0].permission_set_names) === JSON.stringify(["ServerlessSQLDatabaseReadWrite"]) && JSON.stringify(rules[0].project_ids) === JSON.stringify([scope.id]));
  const keysOfApp = () => [...s.account.keys.values()].filter((k) => k.application_id === app.id);
  check("une cle emise a la creation, rattachee au projet de la base", keysOfApp().length === 1 && keysOfApp()[0].default_project_id === scope.id);
  // Refusee sans date par une vraie organisation (essai reel du 23/09/2026) : la connexion
  // expire avec sa cle, sous le plafond de l'organisation (un an par defaut).
  const expiry = Date.parse(keysOfApp()[0].expires_at ?? "");
  check("sa cle expire, sous le plafond de l'organisation (un an)", Number.isFinite(expiry) && expiry > Date.now() + 300 * 86400000 && expiry < Date.now() + 365 * 86400000, keysOfApp()[0].expires_at);
  check("la connexion revient EN PROCESSUS au script qui a cree", typeof made.connection === "string" && made.connection.startsWith(`postgresql://${app.id}:`) && made.connection.includes(keysOfApp()[0].secret_key) && /sslmode=require/.test(made.connection));
  check("... vers l'hote de la base, sur sa base a elle", made.connection.includes(`@${made.database.host}:5432/vitrine?`));
  const again = await facade.create(db, "vitrine", { residency: "fr-par" });
  check("recreer : retrouvee, jamais creee deux fois, et aucune cle de plus", again.created === false && !again.connection && keysOfApp().length === 1 && s.sql.databases.size === 1);
  const url2 = await pgModule.connection(made.database);
  check("connection() EMET une cle de plus, a cote de celle en service", keysOfApp().length === 2 && url2 !== made.connection);
  const url3 = await pgModule.renewPassword(made.database);
  check("renewPassword : une nouvelle cle, et TOUTES les autres retirees", keysOfApp().length === 1 && url3.includes(keysOfApp()[0].secret_key));
  check("... la politique n'a pas bouge", JSON.stringify(policy.rules) === JSON.stringify(rules));
  const exp = await pgModule.connectionExpiry(made.database);
  check("l'echeance de la connexion en service : celle de sa cle", exp.expiresAt === keysOfApp()[0].expires_at && exp.keys === 1, JSON.stringify(exp));
  // L'organisation retire son plafond (reglage de son proprietaire) : les cles suivantes n'expirent plus.
  s.account.maxKeySeconds = 0;
  const url4 = await pgModule.renewPassword(made.database);
  check("sans plafond, la cle nouvelle n'expire pas, comme un mot de passe ailleurs", keysOfApp().length === 1 && url4.includes(keysOfApp()[0].secret_key) && keysOfApp()[0].expires_at === null);
  check("... et l'echeance dite est nulle", (await pgModule.connectionExpiry(made.database)).expiresAt === null);
  const said = await cli(s, dir, ["expiry", "vitrine"]);
  check("la facade le dit : expiry, sans date quand il n'y en a pas", said.code === 0 && said.out.expiresAt === null && said.out.expires === false, JSON.stringify(said.out));
  const n0 = keysOfApp().length;
  const afterCreate = await facade.connectionsAfterCreate(db, again);
  check("revue finale 2.1 : une base qui existait, chez un fournisseur qui EMET a cote : une cle de plus, jamais un refus, la meme pour le schema", keysOfApp().length === n0 + 1 && afterCreate.pooled === afterCreate.direct && afterCreate.pooled.includes(`@${made.database.host}:5432/`));
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── L'export garde hors du fournisseur : une cle qui ne fait que lire ──");
{
  const s = scaleway();
  const dir = project();
  const db = await open(s, dir);
  const made = await facade.create(db, "vitrine", { residency: "fr-par" });
  const scope = [...s.account.projects.values()].find((p) => p.name === "hypervibe-vitrine");
  const bearer = () => [...s.account.applications.values()].find((a) => a.name === "hypervibe-vitrine-export");
  const policyOf = () => [...s.account.policies.values()].find((p) => p.name === "hypervibe-vitrine-export");
  const keysOfExport = () => (bearer() ? [...s.account.keys.values()].filter((k) => k.application_id === bearer().id) : []);
  check("le module porte l'export pour une base qu'un prereglage gere, et dit que ses propres sauvegardes existent a cote", typeof pgModule.exportAccess === "function" && pgModule.meta.exportable() === true && /#backups$/.test(pgModule.meta.ownBackups?.procedure ?? "") && pgModule.meta.unsupported.exportAccess === undefined);
  const looked = await pgModule.exportAccess(made.database, { inspect: true });
  check("inspect : rien n'est fait, rien n'existe encore, aucune autorite a emporter", looked.existing === false && looked.values === null && looked.authority === null && looked.sizeBytes === null && !bearer());
  const first = await pgModule.exportAccess(made.database);
  const rules = policyOf()?.rules ?? [];
  check("une application a elle, hypervibe-<nom>-export, dont la politique ne permet que de LIRE la base, dans le seul projet de la base", Boolean(bearer()) && policyOf()?.application_id === bearer().id && rules.length === 1 && JSON.stringify(rules[0].permission_set_names) === JSON.stringify(["ServerlessSQLDatabaseReadOnly"]) && JSON.stringify(rules[0].project_ids) === JSON.stringify([scope.id]), JSON.stringify(rules));
  check("sa connexion : au nom de cette application, avec une cle faite pour elle, vers l'hote et la base du projet, en TLS exige", first.existing === false && keysOfExport().length === 1 && first.values.url.startsWith(`postgresql://${bearer().id}:`) && first.values.url.includes(keysOfExport()[0].secret_key) && first.values.url.includes(`@${made.database.host}:5432/vitrine?sslmode=require`));
  check("... jamais la connexion du site, dont le porteur n'a pas bouge", [...s.account.applications.values()].filter((a) => a.name === "hypervibe-vitrine-db").length === 1 && bearer().id !== [...s.account.applications.values()].find((a) => a.name === "hypervibe-vitrine-db").id);
  check("sa cle expire sous le plafond de l'organisation, et l'echeance est dite", first.expiresAt === keysOfExport()[0].expires_at && Number.isFinite(Date.parse(first.expiresAt ?? "")));
  const again = await pgModule.exportAccess(made.database);
  check("une cle en place n'est jamais relue : rien n'est refait", again.existing === true && again.values === null && keysOfExport().length === 1);
  const rotated = await pgModule.exportAccess(made.database, { rotate: true });
  check("rotate : une autre cle a cote, l'ancienne reste en service tant que la nouvelle n'est pas rangee", rotated.previousKeys === 1 && keysOfExport().length === 2 && rotated.values.url !== first.values.url);
  const old = await pgModule.removeExportAccess(made.database, { oldKeysOnly: true });
  check("les anciennes retirees une fois la nouvelle rangee, la derniere gardee, le porteur aussi", old.removed.length === 1 && old.kept.length === 1 && keysOfExport().length === 1 && rotated.values.url.includes(keysOfExport()[0].secret_key) && Boolean(bearer()));
  const third = await pgModule.exportAccess(made.database, { rotate: true });
  await third.takeBack();
  await third.takeBack().catch(() => {});
  check("takeBack : la cle de cet appel repart, une fois, et seulement elle (le porteur existait avant)", keysOfExport().length === 1 && Boolean(bearer()) && Boolean(policyOf()));
  const all = await pgModule.removeExportAccess(made.database);
  check("tout retirer : plus de cle, plus de porteur, plus de politique, et la connexion du site intacte", all.removed.length === 2 && !bearer() && !policyOf() && [...s.account.applications.values()].some((a) => a.name === "hypervibe-vitrine-db"), JSON.stringify(all));
  const fresh = await pgModule.exportAccess(made.database);
  await fresh.takeBack();
  check("takeBack d'un premier appel : le porteur que cet appel a fait repart avec sa cle", !bearer() && !policyOf());
  const none = await pgModule.removeExportAccess(made.database);
  check("retirer ce qui n'existe pas : rien, sans erreur", none.removed.length === 0 && none.kept.length === 0);
  const { needed } = await import(at("db", "export.mjs"));
  const side = needed(db);
  check("la facade dit de cet export qu'il est une copie en plus, jamais la seule sauvegarde", side.needed === true && side.only === false && /#backups$/.test(side.backups ?? ""), JSON.stringify(side));
  rmSync(dir, { recursive: true, force: true });
}
{
  // Without a preset: a database reached by its connection alone has no export here.
  const dir = project();
  const { needed } = await import(at("db", "export.mjs"));
  const bare = needed(await facade.openDb({ projectDir: dir, module: pgModule, options: {}, credential: () => null }));
  check("sans prereglage : pas d'export, et ou sont ses sauvegardes", bare.needed === false && /#backups$/.test(bare.procedure ?? "") && pgModule.meta.exportable() === false, JSON.stringify(bare));
  const refused = await thrown(() => pgModule.exportAccess({ id: "x", name: "vitrine" }));
  check("... et le verbe lui-meme repond non pris en charge, avec sa fiche", refused?.code === EXIT.UNSUPPORTED && /#backups$/.test(refused.procedure ?? ""), refused?.message);
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Regle 2 : une chaine de connexion est un secret, entiere ──");
{
  const s = scaleway();
  const dir = project();
  const outputs = [];
  const delivering = local ? [["deliver", "vitrine"], ["renew-password", "vitrine"]] : [];
  for (const argv of [["status"], ["create", "vitrine", "--residency", "fr-par"], ["list"], ["find", "vitrine"], ...delivering, ["quotas"], ["inventory", "--project", "vitrine"], ["requirements"], ["scope"]]) {
    outputs.push([argv[0], await cli(s, dir, argv)]);
  }
  if (!local) {
    // In an organisation's harness these two write nothing: they must not have issued a key
    // first (a key nobody holds), nor retired the ones in service.
    const keys = [...s.account.keys.keys()].sort().join();
    const d = await cli(s, dir, ["deliver", "vitrine"]);
    const n = await cli(s, dir, ["renew-password", "vitrine"]);
    check("dans un harnais d'organisation, livrer ou renouveler est refuse AVANT d'emettre ou de retirer une cle", d.code === EXIT.UNSUPPORTED && n.code === EXIT.UNSUPPORTED && [...s.account.keys.keys()].sort().join() === keys, `${d.code}/${n.code}`);
  }
  const all = JSON.stringify(outputs);
  const secrets = [...s.account.keys.values()].map((k) => k.secret_key);
  check("aucune commande ne montre une cle secrete (ni la cle de gestion, ni celles des connexions)", secrets.every((x) => !all.includes(x)), outputs.filter(([, r]) => secrets.some((x) => JSON.stringify(r).includes(x))).map(([c]) => c).join());
  check("toutes ont reussi", outputs.every(([, r]) => r.code === 0), outputs.filter(([, r]) => r.code !== 0).map(([c, r]) => `${c}:${r.out.error}`).join(" | "));
  const created = outputs.find(([c]) => c === "create")[1].out;
  check("create : la connexion emise est ecrite tout de suite (ou dite non gardee), seul l'hote sort", created.connection?.issued === true && created.connection.host?.endsWith(".pg.sdb.fr-par.scw.cloud") && (local ? created.connection.written === "DATABASE_URL" : created.connection.written === null));
  if (local) {
    const env = readFileSync(join(dir, ".env"), "utf8");
    const app = [...s.account.applications.values()].find((a) => a.name === "hypervibe-vitrine-db");
    const live = [...s.account.keys.values()].filter((k) => k.application_id === app.id);
    check("le .env porte la connexion de la derniere cle, et les autres sont mortes", /^DATABASE_URL=postgresql:\/\//m.test(env) && live.length === 1 && env.includes(live[0].secret_key));
    const d = outputs.find(([c]) => c === "deliver")[1].out;
    check("revue finale 2.1 : deliver dit que le site en ligne garde sa connexion (une cle a cote) jusqu'a son prochain deploiement (needed), renew-password qu'il n'en a plus (now)", d.redeploy === "needed" && outputs.find(([c]) => c === "renew-password")[1].out.redeploy === "now", JSON.stringify(d));
    // Relecture du 19/11/2026 : chaque livraison emet une cle a cote de celles en service, et rien ne
    // le disait. Apres le renouvellement il en reste une : deux livraisons de plus en font trois.
    const again = await cli(s, dir, ["deliver", "vitrine"]);
    const third = await cli(s, dir, ["deliver", "vitrine"]);
    const shown = JSON.stringify([again, third]);
    check("deliver dit combien de connexions sont valables a la fois, et au-dela de deux que seul renew-password retire les autres", d.connectionsInService === 2 && d.connectionsNote === undefined && again.out.connectionsInService === 2 && again.out.connectionsNote === undefined && third.out.connectionsInService === 3 && /renew-password/.test(third.out.connectionsNote ?? ""), JSON.stringify([d.connectionsInService, again.out.connectionsInService, third.out.connectionsInService, third.out.connectionsNote]));
    check("... et dit quoi faire des anciennes, sans rien retirer lui-même (26/11)", /older connection/.test(d.olderConnections ?? "") && /renew-password/.test(d.olderConnections ?? ""), String(d.olderConnections));
    check("... sans montrer aucune cle", [...s.account.keys.values()].every((k) => !shown.includes(k.secret_key)));
  }
  check("la cle de gestion ne part qu'a l'API du fournisseur", s.sql.calls.length > 0 && s.account.calls.length > 0);
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Regle 3 : on ne detruit qu'apres une sauvegarde ou un refus explicite ──");
{
  const s = scaleway();
  const dir = project();
  const db = await open(s, dir);
  const made = await facade.create(db, "vitrine", { residency: "fr-par" });
  const e1 = await thrown(() => pgModule.destroyDatabase(made.database, { confirm: "vitrine" }));
  check("sans sauvegarde ni refus explicite : refus, la base est la", e1 && s.sql.databases.has(made.database.id));
  const e2 = await thrown(() => pgModule.destroyDatabase(made.database, { confirm: "vitrin", backedUp: true }));
  check("un nom mal repete : refus", e2 && s.sql.databases.has(made.database.id));
  const e3 = await thrown(() => pgModule.destroyDatabase({ ...made.database, name: "autre" }, { confirm: "autre", backedUp: true }));
  check("un identifiant qui n'est pas celui de la base nommee : refus", e3 && /not "autre"/.test(e3.message) && s.sql.databases.has(made.database.id));
  // Relecture du 19/11/2026 : sans sa region, une base est cherchee par son identifiant dans les
  // regions du fournisseur, jamais demandee a la premiere de la liste.
  const nowhere = await thrown(() => pgModule.destroyDatabase({ id: "00000000-0000-4000-8000-000000000000", name: "vitrine" }, { confirm: "vitrine", backedUp: true }));
  check("une base dont on ne sait pas ou elle vit, et qu'aucune region ne montre : introuvable (4), dit comme tel, rien de detruit", nowhere?.code === EXIT.NOT_FOUND && /lives is not known/.test(nowhere.message) && s.sql.databases.has(made.database.id), `${nowhere?.code} ${nowhere?.message}`);
  {
    const lost = await facade.create(db, "egaree", { residency: "fr-par" });
    const gone = await pgModule.destroyDatabase({ id: lost.database.id, name: "egaree" }, { confirm: "egaree", backedUp: "refused" });
    check("... et celle qu'une region montre sous ce nom y est trouvee, puis detruite", gone.destroyed === true && !s.sql.databases.has(lost.database.id));
  }
  const arch = await pgModule.archiveDatabase(made.database);
  const app = [...s.account.applications.values()].find((a) => a.name === "hypervibe-vitrine-db");
  check("archiver : plus aucune cle ne se connecte, les donnees restent, calcul minimum a zero", arch.archived && [...s.account.keys.values()].every((k) => k.application_id !== app.id) && s.sql.databases.has(made.database.id) && s.sql.databases.get(made.database.id).cpu_min === 0);
  const back = await facade.create(db, "vitrine", { residency: "fr-par" });
  check("revue finale 2.3 : archiver ne renomme pas (renamedTo nul), et un create du meme nom retrouve la base archivee, ses donnees avec (created: false)", arch.renamedTo === null && back.created === false && back.database.id === made.database.id && s.sql.databases.size === 1);
  check("decision 18 : le module le declare d'avance (meta.archiveFreesName faux), pour que le choix 2 propose de detruire apres la sauvegarde plutot que d'archiver", pgModule.meta.archiveFreesName === false);
  const done = await pgModule.destroyDatabase(made.database, { confirm: "vitrine", backedUp: "refused" });
  const scopeLeft = [...s.account.projects.values()].some((p) => p.name === "hypervibe-vitrine");
  check("detruire (refus de sauvegarde dit) : la base, son porteur et sa politique s'en vont", done.destroyed && !s.sql.databases.has(made.database.id) && ![...s.account.applications.values()].some((a) => a.name === "hypervibe-vitrine-db") && ![...s.account.policies.values()].some((p) => p.name === "hypervibe-vitrine-db"));
  check("... le projet Scaleway reste (il peut porter les fichiers du projet)", scopeLeft);
  // Revue finale 2.7 : l'organisation illisible juste apres la suppression (une erreur passagere).
  const other = await facade.create(db, "atelier", { residency: "fr-par" });
  s.account.failOn = "GET /iam/v1alpha1/api-keys/{id}#1";
  const blind = await pgModule.destroyDatabase(other.database, { confirm: "atelier", backedUp: "refused" });
  s.account.failOn = null;
  check("revue finale 2.7 : l'organisation illisible apres la suppression : la base detruite, et ce qui n'a pas pu etre cherche dit dans left, jamais « rien ne reste »", blind.destroyed === true && blind.left.length === 1 && /hypervibe-atelier-db/.test(blind.left[0]) && /hv-backups-atelier-/.test(blind.left[0]) && [...s.account.applications.values()].some((a) => a.name === "hypervibe-atelier-db"), JSON.stringify(blind.left));
  // Lue par son identifiant, une base effacee repond 403 et non 404 (essai reel du 23/09/2026) :
  // la liste de l'organisation tranche, un refus n'est jamais pris pour une base encore la.
  check("une base effacee, retrouvee par son hote : aucune (null), pas une erreur de droits", (await pgModule.findDatabaseByHost(made.database.host)) === null);
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Regle 5 : « absente » seulement apres une recherche reussie ──");
{
  const s = scaleway();
  const dir = project();
  await open(s, dir);
  const none = await thrown(() => pgModule.findDatabase("fantome"));
  check("aucun projet Scaleway pour ce nom : absente (4), dite comme telle", none?.code === EXIT.NOT_FOUND && /hypervibe-fantome/.test(none.message));
  const refused = scaleway({ sqlRights: false });
  await open(refused, dir);
  await pgModule.createDatabase("vitrine", { residency: "fr-par" }).catch(() => {});
  refused.account.projects.set("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "hypervibe-vitrine", organization_id: refused.account.organizationId });
  const e = await thrown(() => pgModule.findDatabase("vitrine"));
  check("une cle sans droit sur les bases : une erreur, JAMAIS « absente »", e && e.code !== EXIT.NOT_FOUND && /may not/.test(e.message));
  const st = await pgModule.status();
  check("status : la cle elle-meme reste valide, seuls ses droits sur les bases manquent (dit par l'erreur, pas par l'etat)", st.signedIn === true);
  const bad = scaleway();
  await facade.openDb({ projectDir: dir, module: pgModule, options: { preset: "scaleway" }, credential: () => ({ accessKeyId: bad.key.accessKeyId, secretKey: "pas-la-bonne" }), fetchImpl: bad.sql.fetch });
  const st2 = await pgModule.status();
  check("une cle refusee : status « refused », pas « absente »", st2.signedIn === false && st2.reason === "refused");
  await facade.openDb({ projectDir: dir, module: pgModule, options: { preset: "scaleway" }, credential: () => { throw Object.assign(new Error("pas au coffre"), { code: EXIT.NOT_CONFIGURED }); }, fetchImpl: bad.sql.fetch });
  const st3 = await pgModule.status();
  check("pas de cle du tout : status « no-key »", st3.signedIn === false && st3.reason === "no-key");
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Retrouver une base, et adopter un projet par l'hote de sa connexion ──");
{
  const s = scaleway();
  const dir = project();
  const db = await open(s, dir);
  const a = await facade.create(db, "vitrine", { residency: "fr-par" });
  await facade.create(db, "boutique", { residency: "fr-par" });
  const list = await pgModule.listDatabases();
  check("la liste parcourt chaque projet du compte, et rend chaque base a son projet", list.databases.length === 2 && list.databases.some((d) => d.project === "vitrine") && list.databases.some((d) => d.project === "boutique") && list.partial === false);
  check("l'hote d'une base est le sien", pgModule.ownsHost(a.database.host) && !pgModule.ownsHost("ep-cool-1.eu-central-1.aws.neon.tech"));
  const byHost = await pgModule.findDatabaseByHost(a.database.host);
  check("par l'hote de sa connexion : la base, son projet et sa residence", byHost?.id === a.database.id && byHost.project === "vitrine" && byHost.residency === "fr-par");
  check("un hote d'un autre fournisseur : aucune base, sans requete", (await pgModule.findDatabaseByHost("db.exemple.fr")) === null);
  check("un hote du fournisseur sans base : null", (await pgModule.findDatabaseByHost("00000000-0000-4000-8000-000000000000.pg.sdb.fr-par.scw.cloud")) === null);
  s.sql.addBackup(a.database.id, { daysAgo: 1, dbSize: 1073741824 });
  const q = await pgModule.quotas();
  const v = q.databases.find((d) => d.name === "vitrine");
  check("la consommation : la taille de la derniere sauvegarde, et aucun plafond qui ne s'applique pas", v?.storageGB === 1 && q.ceilingsApply === false && q.price.currency === "EUR");
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Regle 6 : ce que le module apporte aux regles ecrites dans les projets ──");
{
  pgModule.configure({ options: { preset: "scaleway" } });
  const rules = pgModule.rules();
  const text = rules[0]?.text ?? "";
  check("une regle de projet, en francais, tiree des plafonds (5 min, le prix de l'heure d'eveil)", rules.length === 1 && rules[0].scope === "project" && /5 min/.test(text) && /0,14 €/.test(text) && /100 € par mois/.test(text), text.slice(0, 200));
  check("aucun tiret cadratin dans la regle", ![String.fromCharCode(0x2013), String.fromCharCode(0x2014)].some((c) => text.includes(c)));
  pgModule.configure({ options: {} });
  check("sans preset : aucune regle (le plan du fournisseur n'est pas connu)", pgModule.rules().length === 0);
}

console.log("\n── Ce qu'un manifeste peut, et ne peut pas, choisir ──");
{
  const s = scaleway();
  pgModule.configure({ credential: () => s.key, options: { preset: "scaleway", apiBase: "https://ailleurs.exemple" }, fetchImpl: s.sql.fetch });
  const before = s.account.calls.length;
  await pgModule.status();
  check("une adresse d'API ecrite dans les options est ignoree : la cle ne part qu'a l'API du fournisseur", s.account.calls.length > before);
  const dir = project();
  const chosen = await facade.runCli(["use", "postgres", "--preset", "scaleway", "--project-dir", dir]);
  const stack = existsSync(join(dir, ".hypervibe", "stack.json")) ? JSON.parse(readFileSync(join(dir, ".hypervibe", "stack.json"), "utf8")) : null;
  check("use : le choix du projet ecrit dans son manifeste de pile", chosen.code === 0 && stack?.db?.provider === "postgres" && stack.db.preset === "scaleway");
  check("un preset inconnu : refuse", (await facade.runCli(["use", "postgres", "--preset", "lune", "--project-dir", dir])).code === EXIT.ERROR);
  check("un module inconnu : refuse (7)", (await facade.runCli(["use", "ailleurs", "--project-dir", dir])).code === EXIT.NOT_CONFIGURED);
  const shipped = await facade.runCli(["providers"]);
  check("providers dit les presets de chaque module", shipped.out.available?.find((p) => p.provider === "postgres")?.presets?.includes("scaleway"));
  const req = await cli(s, dir, ["requirements"]);
  check("requirements : la fenetre du coffre pour l'item du compte, ses deux champs", req.out.credential?.item === "SCALEWAY" && JSON.stringify(req.out.credential.fields) === JSON.stringify(["access_key_id", "secret_access_key"]));
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) {
  console.error(`${failures} ECHEC(S)`);
  process.exit(1);
}
