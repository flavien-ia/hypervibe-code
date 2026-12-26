#!/usr/bin/env node
// test-db-supabase.mjs - Recette of the Supabase database module (scripts/db/providers/supabase),
// against a fake of Supabase's Management API (fixtures/fake-supabase.mjs). The eight rules of
// scripts/db/contract.mjs on this module, what is particular to it (one password per database,
// the pooler shared by a region, its own certificate authority, the Free plan), and the
// schema tool's credentials. No network, no vault.
//
//   node tests/test-db-supabase.mjs

import { X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...p) => pathToFileURL(join(ROOT, "scripts", ...p)).href;
const { assertModule, CAPABILITIES, EXIT } = await import(at("stack", "contract.mjs"));
const contract = await import(at("db", "contract.mjs"));
const facade = await import(at("db", "db.mjs"));
const sbModule = await import(at("db", "providers", "supabase", "index.mjs"));
const { SUPABASE_ROOT_CA, SUPABASE_ROOT_CA_INFO } = await import(at("db", "providers", "supabase", "ca.mjs"));
const { wireSchemaTool } = await import(at("db", "schema-tool.mjs"));
const { fakeSupabase } = await import(at("..", "tests", "fixtures", "fake-supabase.mjs"));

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
  const dir = mkdtempSync(join(tmpdir(), "hv-db-supabase-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "essai", version: "0.0.0" }));
  return dir;
}
const local = facade.DELIVERS_LOCALLY;
const MODULE_DIR = join(ROOT, "scripts", "db", "providers", "supabase");

/** An account with the fake of its API; the module configured on it. */
function supabase(o = {}) {
  const sb = fakeSupabase(o);
  sb.readyAfter = 1;
  const credential = () => ({ token: sb.token, organization: o.configured ?? null });
  return { sb, credential };
}
const open = (s, dir) => facade.openDb({ projectDir: dir, module: sbModule, options: {}, credential: s.credential, fetchImpl: s.sb.fetch });
const cli = (s, dir, argv) => facade.runCli([...argv, "--project-dir", dir], { module: sbModule, options: {}, credential: s.credential, fetchImpl: s.sb.fetch });

console.log("── Le module tient le contrat ──");
{
  check("tous les verbes, requis, optionnels et communs", assertModule(sbModule, contract.MANAGEMENT).length === 0, assertModule(sbModule, contract.MANAGEMENT).join(" | "));
  const r = sbModule.residencies();
  check("des regions de l'Union seulement, Paris par defaut", r.length === 4 && r.every((x) => x.eu === true) && r.find((x) => x.default)?.id === "eu-west-3");
  const cap = sbModule.limits();
  check("le plan gratuit, date : 500 Mo, 5 Go sortants, deux projets actifs, pause a 7 jours, aucune sauvegarde", /^\d{4}-\d{2}-\d{2}$/.test(cap.checkedOn) && cap.perDatabase.storageGB === 0.5 && cap.perDatabase.egressGB === 5 && cap.perAccount.databases === 2 && cap.pauseAfterDays === 7 && cap.perDatabase.backupDays === 0);
  check("une connexion emise remplace celle en service (un seul mot de passe)", sbModule.meta.issuesConnections === true && sbModule.meta.connectionReplaces === true);
  const d = sbModule.driver();
  check("les fichiers du projet existent : client, reglages TLS", [d.clientFile, ...d.supportFiles].every((f) => existsSync(join(ROOT, f))));
  check("l'outil de schema lit ses identifiants dans les reglages TLS livres", /pgCredentials/.test(d.schemaTool.credentials) && /supabase-tls/.test(d.schemaTool.importLine));
}

console.log("\n── L'autorite de Supabase, livree et identique partout ──");
{
  const cert = new X509Certificate(SUPABASE_ROOT_CA);
  check("le certificat livre est la racine attendue, par son empreinte", cert.fingerprint256 === SUPABASE_ROOT_CA_INFO.sha256 && /CN=Supabase Root 2021 CA/.test(cert.subject) && cert.ca === true);
  check("sa date de fin est dite, et c'est la sienne", new Date(cert.validTo).toISOString().slice(0, 10) === SUPABASE_ROOT_CA_INFO.validTo);
  const tls = readFileSync(join(MODULE_DIR, "client", "supabase-tls.ts"), "utf8");
  check("le fichier du projet porte le MEME certificat, a l'octet", tls.includes(SUPABASE_ROOT_CA));
  const client = readFileSync(join(MODULE_DIR, "client", "index.ts"), "utf8");
  check("le client passe par ces reglages, sslmode retire de l'adresse", [client].every((f) => /ssl: supabaseSsl/.test(f) && /withoutSslMode\(/.test(f)));
  check("la verification n'est jamais desactivee", ![tls, client].some((f) => /rejectUnauthorized:\s*false/.test(f)) && /rejectUnauthorized: true/.test(tls));
}

console.log("\n── Quelle organisation ──");
{
  const one = supabase();
  await open(one, project());
  const s1 = await sbModule.scope();
  check("une seule organisation : tranchee, dite", s1.settled === true && s1.source === "unique" && s1.id === "org-essai-hypervibe");
  const two = supabase({ orgs: [{ slug: "org-un", name: "Un" }, { slug: "org-deux", name: "Deux" }] });
  await open(two, project());
  const s2 = await sbModule.scope();
  check("plusieurs : jamais devinee, les candidates listees", s2.settled === false && s2.source === "ambiguous" && s2.candidates.length === 2 && /scope --set/.test(s2.note));
  const e = await thrown(() => sbModule.createDatabase("vitrine", { residency: "eu-west-3" }));
  check("... et rien n'est cree tant qu'elle n'est pas dite", e?.code === EXIT.ERROR && /organisation-choice$/.test(e.procedure ?? "") && two.sb.projects.size === 0);
  const named = supabase({ orgs: [{ slug: "org-un", name: "Un" }, { slug: "org-deux", name: "Deux" }], configured: "org-deux" });
  await open(named, project());
  const made = await sbModule.createDatabase("vitrine", { residency: "eu-west-3" });
  check("reglee par la personne : la base va dans CELLE-LA", made.created && [...named.sb.projects.values()][0].organization_slug === "org-deux");
}

console.log("\n── Creer, et la connexion ──");
{
  const s = supabase();
  const dir = project();
  const db = await open(s, dir);
  s.sb.readyAfter = 2;
  const made = await facade.create(db, "vitrine", { residency: "eu-west-3" });
  const p = [...s.sb.projects.values()][0];
  check("creee a Paris, attendue jusqu'a ce qu'elle soit active, et le dit", made.created && made.database.residency === "eu-west-3" && made.euResident === true && p.status === "ACTIVE_HEALTHY");
  const url = new URL(made.connection);
  check("la connexion passe par le pooler, en mode transaction, au nom du projet", url.hostname === "aws-0-eu-west-3.pooler.supabase.com" && url.port === "6543" && decodeURIComponent(url.username) === `postgres.${p.ref}` && url.searchParams.get("sslmode") === "require");
  check("son mot de passe est celui que le harnais a choisi, et long", decodeURIComponent(url.password) === p.password && p.password.length >= 32);
  check("la forme session, pour pousser le schema : meme identite, port 5432", sbModule.directOf(made.connection).includes(":5432/") && sbModule.directOf(made.connection).includes(url.username));
  const again = await facade.create(db, "vitrine", { residency: "eu-west-3" });
  check("recreer : retrouvee, jamais creee deux fois, et aucun mot de passe change", again.created === false && !again.connection && s.sb.projects.size === 1 && [...s.sb.projects.values()][0].password === p.password);
  const before = p.password;
  const next = await sbModule.connection(made.database);
  check("connection() pose un NOUVEAU mot de passe : l'ancien meurt", p.password !== before && next.includes(encodeURIComponent(p.password)));
  const renewed = await sbModule.renewPassword(made.database);
  check("renewPassword : de meme", renewed.includes(encodeURIComponent(p.password)) && !renewed.includes(encodeURIComponent(before)));
  check("un mot de passe ici n'expire jamais", (await sbModule.connectionExpiry(made.database)).expiresAt === null);
  const far = await thrown(() => facade.create(db, "ailleurs", { residency: "us-east-1" }));
  check("une region hors de l'Union : refusee (6) avant toute creation", far?.code === EXIT.UNSUPPORTED && s.sb.projects.size === 1);
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Le plan gratuit : deux projets actifs ──");
{
  const s = supabase();
  const db = await open(s, project());
  await facade.create(db, "un", { residency: "eu-west-3" });
  await facade.create(db, "deux", { residency: "eu-west-3" });
  const third = await thrown(() => facade.create(db, "trois", { residency: "eu-west-3" }));
  check("un troisieme projet actif est refuse, avec la procedure", third?.code === EXIT.ERROR && /free-plan$/.test(third.procedure ?? "") && s.sb.projects.size === 2);
  const first = await sbModule.findDatabase("un");
  await sbModule.archiveDatabase(first);
  check("archiver met le projet en pause : il ne compte plus", [...s.sb.projects.values()].find((p) => p.name === "un").status === "INACTIVE");
  const q = await sbModule.quotas();
  check("la consommation dit la pause, la taille lue, et les projets actifs face aux deux", q.account.databases === 1 && q.account.databasesMax === 2 && q.databases.find((d) => d.name === "un")?.paused === true && q.databases.find((d) => d.name === "deux")?.storageGB > 0);
  const now = await facade.create(db, "trois", { residency: "eu-west-3" });
  check("... et un nouveau projet passe alors", now.created === true);
}

console.log("\n── Regle 2 : la connexion, un secret entier ──");
{
  const s = supabase();
  const dir = project();
  const outputs = [];
  const delivering = local ? [["deliver", "vitrine"], ["renew-password", "vitrine"]] : [];
  for (const argv of [["status"], ["create", "vitrine", "--residency", "eu-west-3"], ["list"], ["find", "vitrine"], ...delivering, ["quotas"], ["expiry", "vitrine"], ["requirements"], ["scope"]]) {
    outputs.push([argv[0], await cli(s, dir, argv)]);
  }
  const all = JSON.stringify(outputs);
  const p = [...s.sb.projects.values()][0];
  check("toutes ont reussi", outputs.every(([, r]) => r.code === 0), outputs.filter(([, r]) => r.code !== 0).map(([c, r]) => `${c}:${r.out.error}`).join(" | "));
  check("aucune ne montre un mot de passe ni le jeton", !all.includes(p.password) && !all.includes(s.sb.token));
  if (local) {
    const env = readFileSync(join(dir, ".env"), "utf8");
    check("le .env porte le mot de passe EN SERVICE, le dernier pose", env.includes(encodeURIComponent(p.password)));
  }
  if (!local) {
    // In an organisation's harness this command writes nothing: it must not have set a new
    // password first, which would cut the one in service everywhere it is used.
    const inService = p.password;
    const d = await cli(s, dir, ["deliver", "vitrine"]);
    const n = await cli(s, dir, ["renew-password", "vitrine"]);
    check("dans un harnais d'organisation, livrer ou renouveler est refuse AVANT de changer le mot de passe en service", d.code === EXIT.UNSUPPORTED && n.code === EXIT.UNSUPPORTED && [...s.sb.projects.values()][0].password === inService, `${d.code}/${n.code}`);
  }
  const narrowed = await cli(s, dir, ["deliver", "vitrine", "--targets", "production"]);
  check("livrer a moins d'endroits : refuse, l'ancien mot de passe resterait ailleurs", narrowed.code === EXIT.ERROR && /everywhere at once/.test(narrowed.out.error));
  const renewNarrow = await cli(s, dir, ["renew-password", "vitrine", "--targets", "production"]);
  check("renouveler en visant moins d'endroits : refuse (pour tout fournisseur)", renewNarrow.code === EXIT.ERROR && /every place/.test(renewNarrow.out.error));
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Retrouver une base par sa connexion ──");
{
  const s = supabase();
  const db = await open(s, project());
  const made = await facade.create(db, "vitrine", { residency: "eu-west-3" });
  const p = [...s.sb.projects.values()][0];
  check("l'hote du pooler et celui de la base sont les siens, un autre non", sbModule.ownsHost("aws-0-eu-west-3.pooler.supabase.com") && sbModule.ownsHost(`db.${p.ref}.supabase.co`) && !sbModule.ownsHost("db.exemple.fr"));
  const byUser = await sbModule.findDatabaseByHost("aws-0-eu-west-3.pooler.supabase.com", { user: `postgres.${p.ref}` });
  check("par le pooler : l'utilisateur nomme le projet", byUser?.id === p.ref && byUser.residency === "eu-west-3");
  check("par l'hote direct aussi", (await sbModule.findDatabaseByHost(`db.${p.ref}.supabase.co`))?.id === p.ref);
  check("le pooler sans utilisateur : aucune (il est partage par la region)", (await sbModule.findDatabaseByHost("aws-0-eu-west-3.pooler.supabase.com")) === null);
  const adopted = await facade.adoptionOf(db, made.connection);
  check("l'adoption passe l'utilisateur, jamais le mot de passe, et retrouve la base", adopted?.resolved === true && !JSON.stringify(adopted).includes(p.password));
}

console.log("\n── Regle 3 : detruire ──");
{
  const s = supabase();
  const db = await open(s, project());
  const made = await facade.create(db, "vitrine", { residency: "eu-west-3" });
  check("sans le nom exact : refuse", Boolean(await thrown(() => sbModule.destroyDatabase(made.database, { confirm: "vitrin", backedUp: true }))));
  check("sans sauvegarde ni refus explicite : refuse", Boolean(await thrown(() => sbModule.destroyDatabase(made.database, { confirm: "vitrine" }))));
  check("une reference d'une autre base : refuse", Boolean(await thrown(() => sbModule.destroyDatabase({ ...made.database, name: "autre" }, { confirm: "autre", backedUp: true }))));
  const done = await sbModule.destroyDatabase(made.database, { confirm: "vitrine", backedUp: "refused" });
  check("detruite (refus de sauvegarde dit) : le projet Supabase s'en va", done.destroyed === true && s.sb.projects.size === 0);
}

console.log("\n── Le compte, les regles, le registre ──");
{
  const s = supabase();
  await open(s, project());
  const st = await sbModule.status();
  check("status : connecte, organisation dite", st.signedIn === true && st.organisation === "org-essai-hypervibe");
  const refused = fakeSupabase({ rights: false });
  await facade.openDb({ projectDir: project(), module: sbModule, options: {}, credential: () => ({ token: refused.token }), fetchImpl: refused.fetch });
  check("un jeton refuse : dit comme tel, jamais une erreur", (await sbModule.status()).reason === "refused");
  const rules = sbModule.rules();
  const fallback = String(CAPABILITIES.db.fallback);
  const name = fallback.charAt(0).toUpperCase() + fallback.slice(1);
  check("la regle ecrite dans le projet dit la pause, le plafond, l'absence de sauvegarde et propose le fournisseur par defaut", rules.length === 1 && /7 jours/.test(rules[0].text) && /500 Mo/.test(rules[0].text) && /save-project/.test(rules[0].text) && rules[0].text.includes(name));
  const source = readFileSync(join(MODULE_DIR, "index.mjs"), "utf8");
  check("... sans jamais ecrire son nom dans le module (il est scelle ailleurs)", !new RegExp(`\\b${fallback}\\b`, "i").test(source));
  const eu = sbModule.subprocessor({ residency: "eu-west-3" });
  check("registre : societe de Singapour, donnees dans l'Union, clauses types", eu.euResident === true && eu.entry.country === "SG" && /clauses contractuelles types/.test(eu.entry.transferMechanism));
  check("registre : une region non relevee ne promet rien", sbModule.subprocessor({}).euResident === false);
  const req = sbModule.requirements();
  // A collaborator's harness never reads a provider key: no window there (vaultWindow null).
  const asked = facade.requirementsOf({ module: sbModule, provider: "supabase", displayName: "Supabase", secret: undefined });
  const window = asked.vaultWindow ? asked.vaultWindow.join(" ") : null;
  check("la cle demandee est le jeton, l'organisation restant facultative", req.secrets[0].item === "SUPABASE" && JSON.stringify(asked.credential?.fields) === JSON.stringify(["access_token"]) && (window === null || (window.includes("access_token:secret") && !window.includes("organization_slug"))), JSON.stringify(asked));
}

console.log("\n── L'outil de schema verifie le serveur comme l'application ──");
{
  const tool = sbModule.driver().schemaTool;
  const t3 = `import { type Config } from "drizzle-kit";\n\nimport { env } from "~/env";\n\nexport default {\n  schema: "./src/server/db/schema.ts",\n  dialect: "postgresql",\n  dbCredentials: {\n    url: env.DATABASE_URL,\n  },\n  tablesFilter: ["vitrine_*"],\n} satisfies Config;\n`;
  const w = wireSchemaTool(t3, tool);
  check("la forme T3 est reecrite : identifiants par les reglages livres, import ajoute apres les autres", w.changed && w.after.includes(`dbCredentials: ${tool.credentials}`) && w.after.includes(`import { env } from "~/env";\n${tool.importLine}`) && w.after.includes('tablesFilter: ["vitrine_*"]'));
  check("une seconde fois : rien ne change", wireSchemaTool(w.after, tool).changed === false && wireSchemaTool(w.after, tool).reason === null);
  const custom = wireSchemaTool('export default { dbCredentials: { host: "x" } };\n', tool);
  check("une autre forme : laissee telle quelle, et dit", custom.changed === false && custom.after === null && /shape/.test(custom.reason));
  check("pas de fichier : dit", /not found/.test(wireSchemaTool(null, tool).reason));
}

console.log("\n── L'horloge ne sauvegarde pas les bases de ce fournisseur : dit par la facade ──");
{
  const s = supabase();
  const dir = project();
  const db = await open(s, dir);
  await facade.create(db, "vitrine", { residency: "eu-west-3" });
  const t = await cli(s, dir, ["backup-target", "vitrine"]);
  check("backup-target : non pris en charge (6), avec la fiche qui dit ce que le fournisseur garde", t.code === EXIT.UNSUPPORTED && /#backups$/.test(t.out.procedure ?? "") && t.out.target === undefined, JSON.stringify(t.out));
  const r = await cli(s, dir, ["remove-backup-access", "vitrine", "--confirm", "vitrine"]);
  check("remove-backup-access : de meme", r.code === EXIT.UNSUPPORTED && /#backups$/.test(r.out.procedure ?? ""), JSON.stringify(r.out));
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── L'export de la semaine : un role qui ne fait que lire (lot 7, etape 6c) ──");
{
  const s = supabase();
  const dir = project();
  const db = await open(s, dir);
  const made = await facade.create(db, "vitrine", { residency: "eu-west-3" });
  const ref = made.database.id;
  const writes = () => s.sb.queries.filter((q) => !q.readOnly);
  const looked = await sbModule.exportAccess(made.database, { inspect: true });
  check("inspect : rien n'est fait, rien n'existe encore, et l'autorite de Supabase est dite", looked.existing === false && looked.values === null && looked.authority === SUPABASE_ROOT_CA && writes().length === 0 && s.sb.roles(ref).size === 0);
  const first = await sbModule.exportAccess(made.database).catch((e) => ({ thrown: e }));
  const url = new URL(first.values?.url ?? "postgresql://x@y/z");
  const role = s.sb.roles(ref).get("hv_export");
  check("un role hv_export, connecte par le repartiteur en mode session, au nom du role et du projet, avec l'autorite de Supabase",
    !first.thrown && first.existing === false && Boolean(role) && decodeURIComponent(url.username) === `hv_export.${ref}` && url.hostname === "aws-0-eu-west-3.pooler.supabase.com" && url.port === "5432" && url.searchParams.get("sslmode") === "require" && first.authority === SUPABASE_ROOT_CA, first.thrown?.message ?? first.values?.url?.replace(/:[^:@/]+@/, ":***@"));
  check("... qui ne fait que lire : transactions en lecture seule, le schema public, ses tables d'aujourd'hui et celles a venir",
    role?.readOnly === true && ["usage:public", "select:tables", "default:select"].every((g) => role.grants.has(g)) && role.grants.size === 3, JSON.stringify(role ? [...role.grants] : null));
  const password = decodeURIComponent(url.password);
  const [, iterations, salt] = /^SCRAM-SHA-256\$([0-9]+):([^$]+)\$/.exec(role?.password ?? "") ?? [];
  const { scramVerifier } = await import(at("db", "pg-wire.mjs"));
  check("son mot de passe, tire ici, ne voyage jamais en clair : la requete ne porte que ce qu'en garde PostgreSQL",
    password.length >= 32 && !s.sb.queries.some((q) => q.text.includes(password)) && Boolean(salt) && scramVerifier(password, { salt: Buffer.from(salt, "base64"), iterations: Number(iterations) }) === role.password);
  check("... et chaque requete qui ecrit est envoyee comme telle, celles qui lisent en lecture seule", writes().length === 1 && s.sb.queries.filter((q) => q.readOnly).every((q) => !/\b(create|drop|grant|revoke|alter)\b/.test(q.text)));
  const again = await sbModule.exportAccess(made.database);
  check("un role en place n'est jamais relu : il est la ou il a ete range, rien n'est refait", again.existing === true && again.values === null && writes().length === 1 && s.sb.roles(ref).size === 1);
  const rotated = await sbModule.exportAccess(made.database, { rotate: true });
  check("rotate : un autre role a cote, l'ancien reste en service tant que le nouveau n'est pas range", decodeURIComponent(new URL(rotated.values.url).username) === `hv_export_2.${ref}` && rotated.previousKeys === 1 && s.sb.roles(ref).has("hv_export") && s.sb.roles(ref).has("hv_export_2"));
  const old = await sbModule.removeExportAccess(made.database, { oldKeysOnly: true });
  check("les anciens retires une fois le nouveau range, le dernier garde", old.removed.length === 1 && /hv_export$/.test(old.removed[0]) && /hv_export_2$/.test(old.kept[0] ?? "") && [...s.sb.roles(ref).keys()].join() === "hv_export_2");
  const third = await sbModule.exportAccess(made.database, { rotate: true });
  const beforeTakeBack = writes().length;
  await third.takeBack();
  const afterOne = writes().length;
  await third.takeBack().catch(() => {});
  check("takeBack : le role de cet appel repart, une fois, et seulement lui", [...s.sb.roles(ref).keys()].join() === "hv_export_2" && afterOne === beforeTakeBack + 1 && writes().length === afterOne);
  const all = await sbModule.removeExportAccess(made.database);
  check("tout retirer : plus aucun role d'export, et rien d'autre", all.removed.length === 1 && s.sb.roles(ref).size === 0);
  const bad = await thrown(() => sbModule.exportAccess({ id: "pas-une-reference" }));
  check("une base qui n'est pas un projet Supabase : refusee avant toute requete", bad?.code === EXIT.ERROR && !s.sb.queries.some((q) => q.ref === "pas-une-reference"));
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Revue finale 2.1 : jamais une connexion emise sur une base en service ──");
{
  const s = supabase();
  const dir = project();
  const db = await open(s, dir);
  const made = await facade.create(db, "vitrine", { residency: "eu-west-3" });
  const p = [...s.sb.projects.values()][0];
  const urls = await facade.connectionsAfterCreate(db, made);
  check("une base creee : la connexion montree a la creation sert, sa forme session pour le schema, aucun autre mot de passe pose", urls.pooled === made.connection && urls.direct === sbModule.directOf(made.connection) && made.connection.includes(encodeURIComponent(p.password)));
  const before = p.password;
  const again = await facade.create(db, "vitrine", { residency: "eu-west-3" });
  const e = await thrown(() => facade.connectionsAfterCreate(db, again));
  check("une base qui existait (setup-db relance, un clone sans .env) : refus (1, connection-in-service), AVANT tout mot de passe pose", e?.code === EXIT.ERROR && e.reason === "connection-in-service" && /Nothing was issued/.test(e.message) && p.password === before, e?.message);
  if (local) {
    const d = await cli(s, dir, ["deliver", "vitrine"]);
    check("deliver le dit : la connexion du site en ligne est morte, le redeployer tout de suite (redeploy: now)", d.code === 0 && d.out.redeploy === "now" && /Redeploy it now/.test(d.out.redeployNote ?? "") && p.password !== before, JSON.stringify(d.out));
    const n = await cli(s, dir, ["renew-password", "vitrine"]);
    check("renew-password de meme (redeploy: now)", n.code === 0 && n.out.redeploy === "now", JSON.stringify(n.out));
  }
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Revue finale 2.11 et 2.12 : l'entite dans le registre, le plan dans /quotas ──");
{
  const eu = sbModule.subprocessor({ residency: "eu-west-3" });
  check("le registre dit l'entite, hors de l'Union quelle que soit la region (isEUResident faux), la region restant dite par euResident", eu.entry.isEUResident === false && eu.euResident === true && sbModule.subprocessor({}).entry.isEUResident === false);
  const unread = supabase();
  await open(unread, project());
  const q0 = await sbModule.quotas();
  check("un plan que l'API ne dit pas : inconnu, les plafonds du plan gratuit donnes pour reference, et dit", q0.plan === "unknown" && q0.ceilingsApply === true && /could not be read/.test(q0.note) && !/null/.test(q0.note), q0.note);
  const pro = supabase({ orgs: [{ slug: "org-pro", name: "Pro", plan: "pro" }] });
  await open(pro, project());
  await sbModule.createDatabase("vitrine", { residency: "eu-west-3" });
  await sbModule.archiveDatabase(await sbModule.findDatabase("vitrine"));
  const q1 = await sbModule.quotas();
  check("une organisation sur un plan payant : son plan lu, les plafonds du plan gratuit ne s'appliquent pas, et la base en pause est nommee", q1.plan === "pro" && q1.ceilingsApply === false && /Paused: vitrine/.test(q1.note) && !/null/.test(q1.note), q1.note);
  const free = supabase({ orgs: [{ slug: "org-libre", name: "Libre", plan: "free" }] });
  await open(free, project());
  const q2 = await sbModule.quotas();
  check("le plan gratuit, lu comme tel", q2.plan === "free" && q2.ceilingsApply === true && /^Free plan:/.test(q2.note));
  const fetcher = join(ROOT, "scripts", "quotas-fetch.mjs");
  if (existsSync(fetcher)) {
    const text = readFileSync(fetcher, "utf8");
    check("/quotas n'ecrit que les plafonds donnes (jamais « null h compute ») et relaie la note du module", /function ceilingsSaid\(L\)/.test(text) && !/\$\{L\.computeHours\} h compute · /.test(text) && /\+ \(q\.note \? ` \$\{q\.note\}` : ""\)/.test(text));
  }
}

console.log("\n── Revue finale 2.3 : ici, archiver ne libere pas le nom ──");
{
  const s = supabase();
  const dir = project();
  const db = await open(s, dir);
  await facade.create(db, "vitrine", { residency: "eu-west-3" });
  const arch = await sbModule.archiveDatabase(await sbModule.findDatabase("vitrine"));
  const again = await facade.create(db, "vitrine", { residency: "eu-west-3" });
  check("archiver met en pause sans renommer (renamedTo nul), et un create du meme nom retrouve la base archivee (created: false) : le choix 2 lit renamedTo, setup-db --new refuse", arch.renamedTo === null && again.created === false && s.sb.projects.size === 1, JSON.stringify(arch));
  check("decision 18 : le module le declare d'avance (meta.archiveFreesName faux), pour que le choix 2 propose de detruire apres la sauvegarde plutot que d'archiver", sbModule.meta.archiveFreesName === false);
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Revue finale 2.2 : le code du projet cable par la facade (wire-client), sans aucune cle ──");
{
  const s = supabase();
  const t3 = `import { type Config } from "drizzle-kit";\n\nimport { env } from "~/env";\n\nexport default {\n  schema: "./src/server/db/schema.ts",\n  dialect: "postgresql",\n  dbCredentials: {\n    url: env.DATABASE_URL,\n  },\n} satisfies Config;\n`;
  // The collaborator's harness holds no key at all: the credential throws if it is ever read.
  const noKey = (dir, argv) => facade.runCli([...argv, "--project-dir", dir], { module: sbModule, options: {}, credential: () => { throw Object.assign(new Error("aucune cle sur ce poste"), { code: EXIT.NOT_CONFIGURED }); }, fetchImpl: s.sb.fetch });
  const dir = project();
  mkdirSync(join(dir, "src", "server", "db"), { recursive: true });
  writeFileSync(join(dir, "src", "server", "db", "index.ts"), "// le client de T3\n");
  writeFileSync(join(dir, "drizzle.config.ts"), t3);
  const calls = s.sb.calls.length;
  const r = await noKey(dir, ["wire-client"]);
  const tls = join(dir, "src", "server", "db", "supabase-tls.ts");
  const config = readFileSync(join(dir, "drizzle.config.ts"), "utf8");
  check("le client du module pose a la place de celui de T3, et le fichier qu'il importe a cote de lui (sans lui, il ne compile pas)", r.code === 0 && readFileSync(join(dir, "src", "server", "db", "index.ts"), "utf8") === readFileSync(join(MODULE_DIR, "client", "index.ts"), "utf8") && existsSync(tls) && readFileSync(tls, "utf8") === readFileSync(join(MODULE_DIR, "client", "supabase-tls.ts"), "utf8"), JSON.stringify(r.out));
  check("drizzle.config.ts : ses identifiants par les reglages livres, importes de la ou ils sont ; rien de laisse", r.out.config?.changed === true && config.includes(`dbCredentials: ${sbModule.driver().schemaTool.credentials}`) && config.includes('from "./src/server/db/supabase-tls"') && r.out.left?.length === 0);
  check("... sans aucune cle ni aucune requete chez le fournisseur, et la reponse dit les paquets a installer, types compris", s.sb.calls.length === calls && JSON.stringify(r.out.devPackages) === JSON.stringify(["@types/pg"]) && r.out.packages.includes("pg"));
  const again = await noKey(dir, ["wire-client"]);
  check("une seconde fois : la config ne change plus", again.code === 0 && again.out.config?.changed === false && readFileSync(join(dir, "drizzle.config.ts"), "utf8") === config);
  const mono = project();
  mkdirSync(join(mono, "packages", "db", "src"), { recursive: true });
  writeFileSync(join(mono, "packages", "db", "drizzle.config.ts"), t3);
  const m = await noKey(mono, ["wire-client", "--client-dir", join(mono, "packages", "db", "src"), "--config", join(mono, "packages", "db", "drizzle.config.ts")]);
  check("monorepo : le client et son fichier dans le package, l'import de la config pointe la ou il a ete ecrit", m.code === 0 && existsSync(join(mono, "packages", "db", "src", "index.ts")) && existsSync(join(mono, "packages", "db", "src", "supabase-tls.ts")) && readFileSync(join(mono, "packages", "db", "drizzle.config.ts"), "utf8").includes('from "./src/supabase-tls"'), JSON.stringify(m.out));
  const odd = project();
  mkdirSync(join(odd, "src", "server", "db"), { recursive: true });
  writeFileSync(join(odd, "src", "server", "db", "index.ts"), "// le client de T3\n");
  writeFileSync(join(odd, "drizzle.config.ts"), 'export default { dbCredentials: { host: "x" } };\n');
  const o = await noKey(odd, ["wire-client"]);
  check("une config d'une autre forme : laissee telle quelle, et dite dans `left` (la poussee refuserait le certificat)", o.code === 0 && o.out.config?.changed === false && o.out.left.length === 1 && /certificate/.test(o.out.left[0]) && readFileSync(join(odd, "drizzle.config.ts"), "utf8").includes('host: "x"'));
  const moved = project();
  const n = await noKey(moved, ["wire-client"]);
  check("pas de src/server/db/index.ts (T3 l'a deplace) : absent (4), rien d'ecrit", n.code === EXIT.NOT_FOUND && /--client-dir/.test(n.out.error) && !existsSync(join(moved, "src")), JSON.stringify(n.out));
  for (const d of [dir, mono, odd, moved]) rmSync(d, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) {
  console.error(`${failures} ECHEC(S)`);
  process.exitCode = 1;
}
