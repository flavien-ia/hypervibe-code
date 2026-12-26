#!/usr/bin/env node
// test-db-contract.mjs - Recette of the database capability: its contract, its facade, and
// every module this harness ships, against a provider that lives in memory.
//
// The eight rules of scripts/db/contract.mjs are what is checked, each one a defect found in
// the versions published before the seam. No network, no vault, no real database.
//
//   node tests/test-db-contract.mjs

import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...p) => pathToFileURL(join(ROOT, "scripts", ...p)).href;
const { assertModule, EXIT } = await import(at("stack", "contract.mjs"));
const contract = await import(at("db", "contract.mjs"));
const facade = await import(at("db", "db.mjs"));
const { run: runSql } = await import(at("db", "run-sql.mjs"));
const { resolveConnection, searchedFolders, hostOf, wiredElsewhere } = await import(at("db", "connection.mjs"));
const { fakeNeon, FAKE_PASSWORD } = await import(at("..", "tests", "fixtures", "fake-neon.mjs"));
const neonModule = await import(at("db", "providers", "neon", "index.mjs"));

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 220)})`}`);
}
async function thrown(fn) {
  try {
    await fn();
    return null;
  } catch (e) {
    return e;
  }
}
const KEY = "cle-de-gestion-qui-ne-doit-jamais-sortir";

function project() {
  const dir = mkdtempSync(join(tmpdir(), "hv-db-contract-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "essai", version: "0.0.0" }));
  return dir;
}
async function open(neon, dir, credential = { apiKey: KEY }) {
  return facade.openDb({ projectDir: dir, module: neonModule, credential: () => credential, fetchImpl: neon.fetch });
}
const cli = (neon, dir, argv) => facade.runCli([...argv, "--project-dir", dir], { module: neonModule, credential: () => ({ apiKey: KEY }), fetchImpl: neon.fetch });

console.log("── Le contrat ──");
{
  // Fige le 23/09/2026, apres les essais reels de deux fournisseurs de plus. Changer une de ces
  // listes est une decision ecrite au plan, prise ici et dans chaque module a la fois, jamais
  // un effet de bord. Amende le 02/10/2026 (plan, lot 6, etape 5 bis : la sauvegarde par export
  // d'une base sans copies, avec une cle bornee a son projet) : backupAccess, removeBackupAccess.
  // Amende encore le 03/10/2026 (lot 6, etape 5 bis.6 : une telle copie remise dans une base
  // NEUVE, par un passage d'une horloge qui lance des images) : listBackups, restoreJob.
  // Amende une troisieme fois le 08/10/2026 (lot 7, etape 4d : un projet fait par une personne entre
  // dans une organisation sans rien recopier) : requestTransfer, acceptTransfer, et l'exception unique
  // de la regle 7. Amende une quatrieme fois le 12/10/2026 (lot 7, etape 6 : une base dont le
  // fournisseur ne garde rien de restaurable est exportee chaque semaine par le depot de son projet) :
  // exportAccess, removeExportAccess, et ce que lit l'export du depot (EXPORT).
  // Amende une cinquieme fois le 10/12/2026 (decision de l'auteur du 09/12 : une base garde une copie
  // HORS de son fournisseur) : EXPORT dit quand l'export passe au mois (monthlySchedule, egressShare).
  const FROZEN = {
    required: ["residencies", "createDatabase", "listDatabases", "findDatabase", "connection", "renewPassword", "executor", "driver", "limits", "archiveDatabase", "destroyDatabase"],
    optional: ["listCopies", "createCopy", "deleteCopy", "backupJob", "backupAccess", "removeBackupAccess", "listBackups", "restoreJob", "projectAccess", "removeProjectAccess", "suspend", "scope", "ownsHost", "findDatabaseByHost", "connectionExpiry", "requestTransfer", "acceptTransfer", "exportAccess", "removeExportAccess"],
    export: { script: "db-export.mjs", authorityFile: "db-export-ca.pem", env: { url: "DB_EXPORT_URL", endpoint: "DB_EXPORT_S3_ENDPOINT", region: "DB_EXPORT_S3_REGION", bucket: "DB_EXPORT_S3_BUCKET", accessKeyId: "DB_EXPORT_S3_KEY_ID", secretAccessKey: "DB_EXPORT_S3_SECRET" }, prefix: "exports/", keep: 8, schedule: "0 3 * * 1", monthlySchedule: "0 3 1 * *", egressShare: 0.2 },
    env: { url: "DATABASE_URL" },
    preview: "DATABASE_URL_PREVIEW_",
    statusReasons: ["no-key", "refused", "unreachable", "unmanaged"],
    scopeSources: ["configured", "unique", "key", "none", "ambiguous", "unreachable"],
    fallbacks: ["backups", "collaboratorDatabase", "schemaGuard", "cleaningAside"],
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  check("le contrat est celui qui a ete fige : ses verbes, requis et optionnels", same([...contract.MANAGEMENT.required], FROZEN.required) && same([...contract.MANAGEMENT.optional], FROZEN.optional), "un verbe a change : c'est une decision du plan, avec chaque module et cette liste deplaces ensemble");
  check("... ses noms de variables, que les projets deployes lisent", same({ ...contract.ENV }, FROZEN.env) && contract.PREVIEW_PREFIX === FROZEN.preview);
  check("... ce que lit l'export d'un depot (son script, ses secrets, ce qu'il garde), que les depots des projets portent", same(JSON.parse(JSON.stringify(contract.EXPORT)), FROZEN.export) && Object.isFrozen(contract.EXPORT) && Object.isFrozen(contract.EXPORT.env));
  check("... son vocabulaire (raisons d'un statut, sources d'une portee, replis sans copies)", same([...contract.STATUS_REASONS], FROZEN.statusReasons) && same([...contract.SCOPE_SOURCES], FROZEN.scopeSources) && same(Object.keys(contract.FALLBACKS), FROZEN.fallbacks));
  const head = readFileSync(join(ROOT, "scripts", "db", "contract.mjs"), "utf8");
  check("l'en-tete le dit fige, et plus provisoire, et dit ses six amendements", /^\/\/ FROZEN on 23\/09\/2026\. AMENDED on 02\/10\/2026 by a decision of the plan/m.test(head) && /AMENDED again on 03\/10\/2026/.test(head) && /AMENDED a third time on 08\/10\/2026/.test(head) && /AMENDED a fourth time on 12\/10\/2026/.test(head) && /AMENDED a fifth time on 22\/10\/2026 \(the pass before lot 9, decisions 17 and 18/.test(head) && /AMENDED a sixth time on 21\/11\/2026 \(decision of the author the same day/.test(head) && /`withBackups`/.test(head) && !/^\/\/ PROVISIONAL/m.test(head));
  check("decision 17 : le commentaire de driver() nomme supportFiles, schemaTool et versions, et celui de CONNECTION_SOURCES ne dit plus deux scripts aux ordres opposes", /supportFiles\?: string\[\], schemaTool\?: \{importLine: string, credentials: string\}, versions\?: Record<string, string>/.test(head) && /read by the facade's `wire-client`/.test(head) && !/two scripts read the same two files in opposite orders/.test(head) && /which every reader goes through since the final review, 2\.8/.test(head));
  check("decision 18 : le contrat dit ce que chaque module declare de son archivage (meta.archiveFreesName), et ce qu'en fait qui remplace une base", /`meta\.archiveFreesName` \(amendment of 22\/10\/2026\), declared by every module/.test(head) && /proposes to destroy the\s+\/\/\s+database after a backup rather than archive it/.test(head));
  check("la regle 7 dit son exception unique, et qu'aucun autre verbe ne l'atteint", /ONE gesture is the exception, named/.test(head) && /requestTransfer, \/transfer-project/.test(head) && /No other verb is ever reached with it/.test(head));
}
check("onze verbes requis", contract.MANAGEMENT.required.length === 11, contract.MANAGEMENT.required.join());
check("une seule variable, DATABASE_URL, qui ne change pas", contract.ENV.url === "DATABASE_URL");
check("le contrat ne nomme aucun fournisseur", !/neon|supabase|scaleway/i.test(readFileSync(join(ROOT, "scripts", "db", "contract.mjs"), "utf8")));
check("la facade non plus", !/neon|supabase|scaleway/i.test(readFileSync(join(ROOT, "scripts", "db", "db.mjs"), "utf8")));
check("ni la commande SQL, ni les gardes, ni la recherche de la connexion", ["run-sql.mjs", "sql-guard.mjs", "connection.mjs"].every((f) => !/neon|supabase|scaleway/i.test(readFileSync(join(ROOT, "scripts", "db", f), "utf8"))));

console.log("\n── Chaque module livre tient le contrat ──");
{
  const problems = assertModule(neonModule, contract.MANAGEMENT);
  check("neon : tous les verbes, requis, optionnels et communs", problems.length === 0, problems.join(" | "));
  const r = neonModule.residencies();
  check("neon : une residence par defaut, et elle est dans l'UE", r.filter((x) => x.default).length === 1 && r.find((x) => x.default).eu === true);
  check("neon : Londres n'est pas dite dans l'UE", r.find((x) => x.id === "aws-eu-west-2")?.eu === false);
  const cap = neonModule.limits();
  check("neon : des plafonds dates, avec la duree avant la veille", /^\d{4}-\d{2}-\d{2}$/.test(cap.checkedOn) && cap.idleAfterSeconds === 300 && cap.perDatabase.copies === 10);
  check("neon : ce que coute une heure d'eveil est dit (le cout d'une cadence se CALCULE, il ne se tape pas dans une skill)", cap.computeHoursPerAwakeHour > 0 && cap.computeHoursPerAwakeHour <= 1 && cap.computeHoursPerAwakeHour * 730 > cap.perDatabase.computeHours);
  check("neon : le pilote d'un projet et son fichier client sont dits", neonModule.driver().packages.length > 0 && typeof neonModule.driver().clientFile === "string");
}

console.log("\n── Regle 1 : la residence ne se perd jamais ──");
{
  const neon = fakeNeon();
  const dir = project();
  const db = await open(neon, dir);
  const made = await facade.create(db, "vitrine", { residency: "aws-eu-central-1" });
  check("creee ou elle a ete demandee, et le dit", made.created && made.database.residency === "aws-eu-central-1" && made.residencyOk && made.euResident === true);
  const manifest = existsSync(join(dir, ".hypervibe", "resources.json")) ? readFileSync(join(dir, ".hypervibe", "resources.json"), "utf8") : "";
  check("la residence est inscrite au manifeste du projet", /aws-eu-central-1/.test(manifest) && manifest.includes(made.database.id), manifest.slice(0, 200));
  const e = await thrown(() => facade.create(db, "autre", { residency: "lune-1" }));
  check("une residence que le fournisseur n'a pas : refus (code 6), rien n'est cree", e?.code === EXIT.UNSUPPORTED && !neon.state.projects.some((p) => p.name === "autre"));
  neon.state.createsIn = "aws-us-east-1";
  const e2 = await thrown(() => facade.create(db, "ailleurs", { residency: "aws-eu-central-1" }));
  check("creee AILLEURS que demande : c'est une erreur, dite, jamais un succes", e2?.code === EXIT.ERROR && /aws-us-east-1/.test(e2.message));
  neon.state.createsIn = null;
  const old = neon.addProject("ancienne");
  delete old.region_id;
  const found = await facade.create(db, "ancienne", { residency: "aws-eu-central-1", record: false });
  check("base existante dont le fournisseur ne dit pas la region : « inconnue », jamais supposee", found.created === false && found.database.residency === null && found.residencyOk === false && found.euResident === null);
  neon.addProject("americaine", { region: "aws-us-east-1" });
  const us = await facade.create(db, "americaine", { residency: "aws-eu-central-1", record: false });
  check("base existante hors UE : dite telle quelle", us.database.residency === "aws-us-east-1" && us.euResident === false && us.residencyOk === false);
  check("l'entree du registre de confidentialite suit la residence reelle", neonModule.subprocessor({ residency: "aws-eu-central-1" }).euResident === true && neonModule.subprocessor({ residency: "aws-us-east-1" }).euResident === false && neonModule.subprocessor({}).euResident === false);
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Regle 2 : une chaine de connexion est un secret, entiere ──");
{
  const neon = fakeNeon();
  const dir = project();
  neon.addProject("vitrine");
  const outputs = [];
  // Writing a connection into a project's local files is the person's harness only: in an
  // organisation the facade says so (code 6) and the administrator's own script files it.
  const local = facade.DELIVERS_LOCALLY;
  const delivering = local ? [["deliver", "vitrine"], ["renew-password", "vitrine"]] : [];
  for (const argv of [["status"], ["list"], ["find", "vitrine"], ["create", "vitrine", "--residency", "aws-eu-central-1"], ...delivering, ["copies", "vitrine"], ["quotas"], ["inventory", "--project", "vitrine"]]) {
    const r = await cli(neon, dir, argv);
    outputs.push([argv[0], r]);
  }
  const db = await open(neon, dir);
  const inProcess = await facade.connectionOf(db, "vitrine");
  check("en processus, un script obtient la chaine (connectionOf), mise en commun par defaut", /-pooler\./.test(inProcess.url) && inProcess.database.name === "vitrine");
  check("... ou la connexion directe, pour un outil de schema", !/-pooler\./.test((await facade.connectionOf(db, "vitrine", { pooled: false })).url));
  const existing = await facade.connectionsAfterCreate(db, { created: false, database: inProcess.database });
  check("revue finale 2.1 : une base qui existait, chez un fournisseur qui relit sa connexion : relue (jamais refusee), la directe pour le schema", existing.pooled === inProcess.url && !/-pooler\./.test(existing.direct));
  if (!local) {
    const refused = await cli(neon, dir, ["deliver", "vitrine"]);
    check("ce harnais n'ecrit pas de chaine dans les fichiers d'un projet : dit (code 6), rien n'est ecrit", refused.code === EXIT.UNSUPPORTED && !existsSync(join(dir, ".env")));
    const renewed = await cli(neon, dir, ["renew-password", "vitrine"]);
    // The refusal comes BEFORE the provider is asked: a renewed password nobody writes anywhere
    // would leave production without its database.
    check(
      "... et le refus vient avant toute demande au fournisseur : le mot de passe en service n'est ni renouvele ni perdu",
      renewed.code === EXIT.UNSUPPORTED && /Nothing was issued/.test(renewed.out.error) && (await facade.connectionOf(db, "vitrine")).url === inProcess.url,
      renewed.out.error,
    );
    writeFileSync(join(dir, ".env"), `DATABASE_URL=${inProcess.url}
`);
  }
  const checked = await cli(neon, dir, ["check"]);
  outputs.push(["check", checked]);
  const all = JSON.stringify(outputs);
  check("aucune commande ne montre le mot de passe", !all.includes(FAKE_PASSWORD), outputs.filter(([, r]) => JSON.stringify(r).includes(FAKE_PASSWORD)).map(([c]) => c).join());
  check("... ni la cle de gestion", !all.includes(KEY));
  check("toutes ont reussi", outputs.every(([, r]) => r.code === 0), outputs.filter(([, r]) => r.code !== 0).map(([c, r]) => `${c}:${r.out.error}`).join(" | "));
  check("check dit que la base repond, et par quel hote", checked.out.ok === true && checked.out.host?.endsWith(".neon.tech"));
  if (local) {
    const env = readFileSync(join(dir, ".env"), "utf8");
    check("deliver ecrit DATABASE_URL dans le .env du projet", /^DATABASE_URL=postgresql:\/\//m.test(env));
    check("la connexion mise en commun par defaut", /-pooler\./.test(env));
    check("renew-password a livre la NOUVELLE chaine (l'ancien mot de passe est mort)", env.includes(`${FAKE_PASSWORD}-2`) && !env.includes(`${FAKE_PASSWORD}-1@`));
    check("deliver ne montre que l'hote", outputs.find(([c]) => c === "deliver")[1].out.host?.endsWith(".neon.tech"));
    const delivered = outputs.find(([c]) => c === "deliver")[1].out;
    check("revue finale 2.1 : deliver dit ce que le site en ligne attend (needed : sa connexion tient jusqu'a son prochain deploiement), renew-password qu'il n'en a plus (now)", delivered.redeploy === "needed" && /next deployment/.test(delivered.redeployNote ?? "") && outputs.find(([c]) => c === "renew-password")[1].out.redeploy === "now");
    const direct = await cli(neon, dir, ["deliver", "vitrine", "--direct"]);
    check("--direct : la connexion directe, pour un outil de schema", direct.code === 0 && !/-pooler\./.test(readFileSync(join(dir, ".env"), "utf8")));
  }
  check("la cle de gestion ne part qu'a l'API du fournisseur", neon.calls.filter((c) => JSON.stringify(c.headers).includes(KEY)).every((c) => c.url.startsWith("https://console.neon.tech/")));
  check("la chaine ne part qu'a l'hote de la base", neon.state.sql.every((s) => s.host.endsWith(".neon.tech")));
  rmSync(dir, { recursive: true, force: true });
}
{
  const neon = fakeNeon();
  const e = await thrown(async () => neonModule.executor(`postgres://app:${FAKE_PASSWORD}@db.exemple.fr:5432/app`, { fetchImpl: neon.fetch }));
  check("un hote qui n'est pas celui du fournisseur : refuse, et AUCUN envoi", e?.code === EXIT.ERROR && neon.calls.length === 0 && /db\.exemple\.fr/.test(e.message) && !e.message.includes(FAKE_PASSWORD));
}

console.log("\n── Regle 3 : on ne detruit qu'apres une sauvegarde ou un refus explicite ──");
{
  const neon = fakeNeon();
  const dir = project();
  const p = neon.addProject("vitrine");
  const db = await open(neon, dir);
  const database = await neonModule.findDatabase("vitrine");
  check("sans le nom exact : refuse", (await thrown(() => neonModule.destroyDatabase(database, { confirm: "vitrin", backedUp: true })))?.code === EXIT.ERROR);
  check("sans sauvegarde ni refus : refuse", (await thrown(() => neonModule.destroyDatabase(database, { confirm: "vitrine" })))?.code === EXIT.ERROR && neon.state.projects.length === 1);
  check("la commande aussi", (await cli(neon, dir, ["destroy", "vitrine", "--confirm", "vitrine"])).code === EXIT.ERROR && neon.state.projects.length === 1);
  const archived = await cli(neon, dir, ["archive", "vitrine", "--confirm", "vitrine"]);
  check("archiver : renommee, calcul suspendu, donnees gardees", archived.code === 0 && archived.out.archived === true && p.name === "[archive] vitrine" && p.endpoints[0].current_state === "idle" && neon.state.projects.length === 1);
  const told = await cli(neon, dir, ["requirements"]);
  check("decision 18 : neon declare d'avance que son archivage libere le nom (l'archive est renommee), et la facade le donne aux skills", neonModule.meta.archiveFreesName === true && archived.out.renamedTo === "[archive] vitrine" && told.code === 0 && told.out.archiveFreesName === true, JSON.stringify(told.out));
  p.name = "vitrine";
  p.endpoints[0].current_state = "active";
  neon.fail = { "PATCH /projects/": 403 };
  const refused = await neonModule.archiveDatabase(await neonModule.findDatabase("vitrine"));
  check("renommage refuse par le fournisseur : jamais annonce comme fait", refused.archived === false && refused.renamedTo === null && refused.errors.length > 0);
  neon.fail = {};
  const wrong = await thrown(() => neonModule.archiveDatabase({ id: p.id, name: "autre-projet" }));
  check("un identifiant qui n'est pas celui de la base nommee : refuse", wrong?.code === EXIT.ERROR && p.name === "vitrine");
  const gone = await cli(neon, dir, ["destroy", "vitrine", "--confirm", "vitrine", "--backed-up", "refused"]);
  check("avec le nom et un refus explicite de sauvegarde : detruite", gone.code === 0 && gone.out.destroyed === true && neon.state.projects.length === 0);
  void db;
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Regle 4 : le SQL destructeur est refuse, quel que soit le fournisseur ──");
{
  const neon = fakeNeon();
  const dir = project();
  const p = neon.addProject("vitrine");
  writeFileSync(join(dir, ".env"), `DATABASE_URL=postgresql://owner:${FAKE_PASSWORD}@ep-${p.id}.eu-central-1.aws.neon.tech/neondb\n`);
  const sql = (argv) => runSql(argv, { module: neonModule, fetchImpl: neon.fetch, env: {}, cwd: dir });
  const drop = await sql(["DROP TYPE humeur"]);
  check("DROP sans drapeau : code 6, avant toute connexion", drop.code === 6 && neon.state.sql.length === 0);
  const one = await sql(["SELECT 1 AS ok"]);
  check("une instruction : meme sortie qu'avant la couture", one.code === 0 && JSON.parse(one.stdout).rows[0].ok === "1" && JSON.parse(one.stdout).command === "SELECT");
  const batch = await sql(["CREATE TABLE t (id int); INSERT INTO t VALUES (1)"]);
  check("plusieurs instructions : un lot atomique", batch.code === 0 && JSON.parse(batch.stdout).atomic === true && neon.state.sql.at(-1).body.queries.length === 2);
  const boom = await sql(["--no-tx", "CREATE TABLE a (id int); SELECT boom; SELECT 2"]);
  check("--no-tx : l'echec dit combien d'instructions sont deja appliquees", boom.code === 1 && /1\.\.1 were already applied/.test(boom.stderr), boom.stderr);
  const flagged = await sql(["--destructif", "DROP TYPE humeur"]);
  check("avec le drapeau, l'instruction part", flagged.code === 0);
  check("la chaine n'apparait dans aucune sortie", ![drop, one, batch, boom, flagged].some((r) => (r.stdout + r.stderr).includes(FAKE_PASSWORD)));
  writeFileSync(join(dir, ".env"), `DATABASE_URL=postgres://app:${FAKE_PASSWORD}@db.exemple.fr/app\n`);
  const foreign = await sql(["SELECT 1"]);
  check("une base hebergee ailleurs : refusee en nommant l'hote, sans la chaine", foreign.code === 1 && /db\.exemple\.fr/.test(foreign.stderr) && !foreign.stderr.includes(FAKE_PASSWORD));
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Regle 5 : « absente » seulement apres une recherche reussie ──");
{
  const neon = fakeNeon();
  const dir = project();
  const p = neon.addProject("vitrine");
  p.branches.push({ id: "br-dev", name: "dev-collab-alice", default: false });
  check("introuvable apres une liste lue : code 4, et l'organisation lue est nommee", await (async () => {
    const r = await cli(neon, dir, ["find", "inconnue"]);
    return r.code === EXIT.NOT_FOUND && /Neon/.test(r.out.error);
  })());
  for (const status of [401, 403, 429, 500]) {
    neon.fail = { "GET /projects": status };
    const r = await cli(neon, dir, ["find", "vitrine"]);
    check(`liste refusee (${status}) : une ERREUR, jamais « absente »`, r.code === EXIT.ERROR, `code ${r.code}`);
  }
  neon.fail = { "GET /projects/": 403 };
  const copies = await cli(neon, dir, ["delete-copy", "vitrine", "dev-collab-alice"]);
  check("copies illisibles : la suppression ECHOUE, elle ne dit pas « deja absente »", copies.code === EXIT.ERROR && p.branches.length === 2);
  neon.fail = {};
  const gone = await cli(neon, dir, ["delete-copy", "vitrine", "dev-collab-alice"]);
  check("copies lues : supprimee", gone.code === 0 && gone.out.deleted === true);
  const absent = await cli(neon, dir, ["delete-copy", "vitrine", "dev-collab-bob"]);
  check("copies lues, copie introuvable : « absente » est alors une vraie reponse", absent.code === 0 && absent.out.absent === true);
  const main = await cli(neon, dir, ["delete-copy", "vitrine", "main"]);
  check("la copie principale (la base elle-meme) n'est jamais supprimee", main.code === EXIT.ERROR && p.branches.some((b) => b.default));
  const locked = await facade.runCli(["find", "vitrine", "--project-dir", dir], {
    module: neonModule,
    fetchImpl: neon.fetch,
    credential: () => {
      throw Object.assign(new Error("The vault is closed."), { code: EXIT.LOCKED });
    },
  });
  check("coffre ferme : code 2, jamais « absente »", locked.code === EXIT.LOCKED);
  // `eager` : un script qui lance plusieurs services en parallele lit la cle A L'OUVERTURE. Lire le
  // coffre arrete tout le processus : une lecture qui tombe au milieu des requetes des autres
  // services laisse expirer leurs minuteries (vu le 20/09/2026 sur la mesure des quotas).
  {
    let reads = 0;
    const counting = () => {
      reads += 1;
      return { apiKey: KEY };
    };
    await facade.openDb({ projectDir: dir, module: neonModule, credential: counting, fetchImpl: neon.fetch });
    check("sans `eager`, ouvrir la base ne lit pas la cle (un verbe la lira quand il en aura besoin)", reads === 0);
    const before = neon.calls?.length ?? 0;
    await facade.openDb({ projectDir: dir, module: neonModule, credential: counting, fetchImpl: neon.fetch, eager: true });
    check("avec `eager`, la cle est lue a l'ouverture, et aucune requete n'est encore partie", reads === 1 && (neon.calls?.length ?? 0) === before);
    const shut = await facade
      .openDb({
        projectDir: dir,
        module: neonModule,
        fetchImpl: neon.fetch,
        eager: true,
        credential: () => {
          throw Object.assign(new Error("The vault is closed."), { code: EXIT.LOCKED });
        },
      })
      .catch((e) => e);
    check("avec `eager`, un coffre ferme se dit a l'ouverture, avec son code (2)", shut?.code === EXIT.LOCKED);
  }
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── L'organisation lue n'est jamais devinee ──");
{
  const several = fakeNeon({ organisations: [{ id: "org-a", name: "A" }, { id: "org-b", name: "B" }] });
  several.addProject("vitrine", { orgId: "org-b" });
  const dir = project();
  const r = await cli(several, dir, ["status"]);
  check("plusieurs organisations : aucune n'est choisie, et c'est dit", r.out.organisation === null && r.out.organisationSource === "ambiguous" && /plusieurs organisations/.test(r.out.account));
  const named = await facade.runCli(["find", "vitrine", "--project-dir", dir], { module: neonModule, credential: () => ({ apiKey: KEY, orgId: "org-b" }), fetchImpl: several.fetch });
  check("l'organisation reglee par la personne gagne, et porte chaque appel de liste", named.code === 0 && several.calls.at(-1).url.includes("org_id=org-b"));
  // Adopting by host (3.3.9): the key belongs to two organisations, none recorded, and its listing
  // without org_id answers for the default one only, while the project lives in the other.
  const split = fakeNeon({ organisations: [{ id: "org-a", name: "A" }, { id: "org-b", name: "B" }], defaultOrg: "org-a" });
  const elsewhere = split.addProject("boutique", { orgId: "org-b" });
  neonModule.configure({ credential: () => ({ apiKey: KEY }), fetchImpl: split.fetch });
  const adopted = await neonModule.findDatabaseByHost(`ep-${elsewhere.id}-pooler.eu-central-1.aws.neon.tech`);
  check("reprendre une base : l'hote la trouve dans une autre organisation de la cle", adopted?.id === elsewhere.id, JSON.stringify(adopted));
  check("... et l'hote d'aucune base reste introuvable, sans erreur", (await neonModule.findDatabaseByHost("ep-absent.eu-central-1.aws.neon.tech")) === null);
  const orgKey = fakeNeon({ keyKind: "organisation" });
  orgKey.addProject("vitrine");
  check("cle d'organisation : aucun parametre, et c'est dit", (await cli(orgKey, dir, ["status"])).out.organisationSource === "key");
  const flaky = fakeNeon({ organisations: [{ id: "org-a", name: "A" }] });
  flaky.addProject("vitrine", { orgId: "org-a" });
  const db = await open(flaky, dir);
  flaky.fail = { "GET /users/me/organizations": 503 };
  const first = await neonModule.status();
  flaky.fail = {};
  const second = await neonModule.status();
  check("une panne de l'API n'est pas une reponse, et ne se memorise pas", first.organisationSource === "unreachable" && second.organisationSource === "unique" && second.organisation === "org-a", `${first.organisationSource} -> ${second.organisationSource}`);
  void db;

  // POURQUOI la cle est inutilisable : un mot du contrat, jamais le texte libre de `detail`
  // (une skill en mode silencieux distingue « cle absente » de « panne reseau » la-dessus).
  const plain = fakeNeon();
  plain.addProject("vitrine");
  const ok = await cli(plain, dir, ["status"]);
  check("status, cle acceptee : aucune raison a donner", ok.code === 0 && ok.out.signedIn === true && ok.out.reason === undefined);
  const asked = plain.calls.length;
  const absent = await facade.runCli(["status", "--project-dir", dir], { module: neonModule, fetchImpl: plain.fetch, credential: () => { throw Object.assign(new Error("no provider key in this harness"), { code: EXIT.NOT_CONFIGURED }); } });
  check("status, cle absente : « no-key », et RIEN n'a ete demande au fournisseur", absent.code === 0 && absent.out.signedIn === false && absent.out.reason === "no-key" && plain.calls.length === asked, `${absent.code} ${absent.out.reason} ${plain.calls.length - asked} appel(s)`);
  for (const http of [401, 403]) {
    plain.fail = { "GET /projects": http };
    const r2 = await cli(plain, dir, ["status"]);
    check(`status, cle refusee (${http}) : « refused »`, r2.code === 0 && r2.out.signedIn === false && r2.out.reason === "refused", `${r2.code} ${r2.out.reason}`);
  }
  for (const http of [429, 500, 503]) {
    plain.fail = { "GET /projects": http };
    const r2 = await cli(plain, dir, ["status"]);
    check(`status, fournisseur en panne (${http}) : « unreachable », jamais « cle absente »`, r2.out.signedIn === false && r2.out.reason === "unreachable", `${r2.out.reason}`);
  }
  plain.fail = {};
  const silent = await facade.runCli(["status", "--project-dir", dir], { module: neonModule, credential: () => ({ apiKey: KEY }), fetchImpl: async () => { throw new Error("getaddrinfo ENOTFOUND"); } });
  check("status, reseau coupe : « unreachable »", silent.code === 0 && silent.out.signedIn === false && silent.out.reason === "unreachable", `${silent.out.reason}`);
  check("les raisons de status sont celles du contrat", [absent.out.reason, "refused", "unreachable"].every((x) => contract.STATUS_REASONS.includes(x)));
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── La partie du compte : ce que le fournisseur dit vraiment, et ce qui n'est PAS une reponse ──");
{
  // Porte depuis la recette de l'ancien script d'organisation, que ce module remplace.
  const { resolveOrg } = await import(at("db", "providers", "neon", "org.mjs"));
  const answering = (status, body = {}) => ({ call: async () => ({ ok: status >= 200 && status < 300, status, json: body }) });
  check("aucune organisation sur le compte", (await resolveOrg(answering(200, { organizations: [] }))).source === "none");
  for (const status of [403, 404]) {
    check(`${status} : le point d'entree est refuse, la cle porte sa propre portee`, (await resolveOrg(answering(status))).source === "key");
  }
  for (const status of [401, 408, 429, 500, 502, 503]) {
    const r = await resolveOrg(answering(status));
    check(`${status} : indetermine, jamais « la cle porte sa portee »`, r.source === "unreachable", r.source);
  }
  const cut = await resolveOrg({
    call: async () => {
      throw new Error("reseau coupe");
    },
  });
  check("reseau coupe : indetermine", cut.source === "unreachable");
  let asked = 0;
  const configured = await resolveOrg({
    configured: "org-regle",
    call: async () => {
      asked += 1;
      return { ok: false, status: 500, json: null };
    },
  });
  check("le reglage de la personne gagne sans meme interroger le fournisseur", configured.source === "configured" && configured.orgId === "org-regle" && asked === 0);
  const one = fakeNeon({ organisations: [{ id: "org-a", name: "A" }] });
  one.addProject("vitrine", { orgId: "org-a" });
  const dir = project();
  await open(one, dir);
  await neonModule.status();
  await neonModule.status();
  check("une reponse certaine n'est demandee qu'une fois par commande", one.calls.filter((c) => c.url.includes("/users/me/organizations")).length === 1);
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── La partie du compte qui est lue : dite, et enregistree sans jamais deviner ──");
{
  const several = fakeNeon({ organisations: [{ id: "org-a", name: "A" }, { id: "org-b", name: "B" }] });
  several.addProject("vitrine", { orgId: "org-b" });
  const dir = project();
  const seen = await cli(several, dir, ["scope"]);
  check("plusieurs organisations : non tranche, les candidates sont montrees, aucune n'est choisie", seen.code === 0 && seen.out.settled === false && seen.out.source === "ambiguous" && seen.out.id === null && seen.out.candidates.length === 2, JSON.stringify(seen.out));
  check("le vocabulaire est celui du contrat", contract.SCOPE_SOURCES.includes(seen.out.source));
  const listed = await cli(several, dir, ["list"]);
  check("une liste lue sans savoir quelle organisation se dit « partielle »", listed.code === 0 && listed.out.partial === true);
  const written = [];
  const record = (secret, field, value, opts) => {
    written.push({ item: secret.item, field, value, service: opts?.service });
    return "updated";
  };
  const inject = { module: neonModule, credential: () => ({ apiKey: KEY }), fetchImpl: several.fetch, recordSetting: record };
  const typo = await facade.runCli(["scope", "--set", "org-c", "--project-dir", dir], inject);
  check("un identifiant que le compte ne montre pas est refuse, rien n'est enregistre", typo.code === EXIT.ERROR && written.length === 0 && /org-a/.test(typo.out.error), JSON.stringify(typo.out));
  const before = several.calls.length;
  const malformed = await facade.runCli(["scope", "--set", "n'importe quoi", "--project-dir", dir], inject);
  check("un identifiant mal forme est refuse avant toute requete", malformed.code === EXIT.ERROR && written.length === 0 && several.calls.length === before);
  const set = await facade.runCli(["scope", "--set", "org-b", "--project-dir", dir], inject);
  check("le bon identifiant est enregistre a cote de la cle, dans le champ que le module declare", set.code === 0 && set.out.recorded === true && written.length === 1 && written[0].item === neonModule.meta.secret.item && written[0].field === "orgId" && written[0].value === "org-b", JSON.stringify(set.out));
  const one = fakeNeon({ organisations: [{ id: "org-a", name: "A" }] });
  one.addProject("vitrine", { orgId: "org-a" });
  const single = await cli(one, dir, ["scope"]);
  check("une seule organisation : tranche, et la liste n'est pas partielle", single.out.settled === true && single.out.source === "unique" && single.out.id === "org-a" && (await cli(one, dir, ["list"])).out.partial === false);
  const already = await facade.runCli(["scope", "--project-dir", dir], { module: neonModule, credential: () => ({ apiKey: KEY, orgId: "org-b" }), fetchImpl: several.fetch });
  check("deja reglee : tranche, et les candidates restent montrees (pour refuser une faute de frappe plus tard)", already.out.settled === true && already.out.source === "configured" && already.out.id === "org-b" && already.out.candidates.length === 2);
  // Where each harness keeps the credential decides who may record.
  const creds = await import(at("db", "credentials.mjs"));
  if (creds.MANAGES_DATABASES) {
    const calls = [];
    const writeVault = (item, fields, opts) => {
      calls.push({ item, fields, opts });
      return "updated";
    };
    const state = creds.recordSetting(neonModule.meta.secret, "orgId", "org-b", { service: "X", writeVault });
    check("harnais a coffre : le reglage rejoint l'item de la cle, en champ texte, sans le remplacer", state === "updated" && calls[0].item === neonModule.meta.secret.item && calls[0].fields.length === 1 && calls[0].fields[0].name === "org_id" && calls[0].fields[0].type === "text");
    check("un champ que le module ne declare pas est refuse", (await thrown(() => creds.recordSetting(neonModule.meta.secret, "inconnu", "x", { writeVault })))?.code === EXIT.ERROR && calls.length === 1);
  } else {
    check("collaborateur : rien ne s'enregistre, et la reponse dit qui fait le geste (code 7)", (await thrown(() => creds.recordSetting(neonModule.meta.secret, "orgId", "org-b")))?.code === EXIT.NOT_CONFIGURED);
  }
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Adopter un projet qui a deja sa base : retrouvee par l'hote de sa connexion ──");
{
  const neon = fakeNeon();
  const dir = project();
  const p = neon.addProject("vitrine");
  neon.addProject("blog");
  const db = await open(neon, dir);
  const url = await neonModule.connection(await neonModule.findDatabase("vitrine"), { pooled: true });
  const adopted = await facade.adoptionOf(db, url);
  check("la connexion mise en commun d'un projet designe sa base, avec sa residence", adopted?.resolved === true && adopted.entry.id === p.id && adopted.entry.name === "vitrine" && adopted.entry.fields.region === "aws-eu-central-1", JSON.stringify(adopted));
  check("rien de la connexion n'est garde : ni mot de passe, ni URL", !JSON.stringify(adopted).includes(FAKE_PASSWORD) && !JSON.stringify(adopted).includes("postgresql://"));
  const before = neon.calls.length;
  const elsewhere = await facade.adoptionOf(db, "postgresql://u:" + ["un", "-secret"].join("") + "@db.exemple.org:5432/app");
  check("un hote qui n'est pas celui du fournisseur : rien n'est consigne sous son nom, et aucune requete ne part", elsewhere?.resolved === false && elsewhere.ours === false && elsewhere.entry === null && elsewhere.host === "db.exemple.org" && neon.calls.length === before, JSON.stringify(elsewhere));
  const unknown = await facade.adoptionOf(db, "postgresql://u:" + ["un", "-secret"].join("") + "@ep-inconnu.eu-central-1.aws.neon.tech/neondb");
  check("un hote du fournisseur qu'aucune base ne porte : non resolu apres une recherche qui a tourne, l'hote seul est consigne", unknown?.resolved === false && unknown.reason === null && unknown.entry?.fields.host === "ep-inconnu.eu-central-1.aws.neon.tech" && !unknown.entry.id && neon.calls.length > before, JSON.stringify(unknown));
  neon.fail = { "GET /projects/": 500 };
  const blind = await facade.adoptionOf(db, url);
  check("des points d'acces illisibles : la raison est DITE, jamais « aucune base » (regle 5), et l'hote reste consigne", blind?.resolved === false && /could not be read/.test(blind.reason ?? "") && blind.entry?.fields.host === hostOf(url) && !JSON.stringify(blind).includes(FAKE_PASSWORD), JSON.stringify(blind));
  neon.fail = {};
  const noKey = await facade.openDb({ projectDir: dir, module: neonModule, fetchImpl: neon.fetch, credential: () => { throw Object.assign(new Error("no provider key in this harness"), { code: EXIT.NOT_CONFIGURED }); } });
  const calls = neon.calls.length;
  const keyless = await facade.adoptionOf(noKey, url);
  {
    // The manifest recognises a database it already holds: by its id, its name, and last by its
    // HOST (adopted where no key could say more). Adopting twice used to write it twice.
    const { sameResource } = await import(at("manifest", "same-resource.mjs"));
    const hostOnly = { kind: "neon-project", host: "ep-a.eu-central-1.aws.neon.tech" };
    check("manifeste : une base connue par son hote seul est reconnue au second passage (pas de doublon)", sameResource(hostOnly, { ...hostOnly }) === true);
    check("manifeste : resolue plus tard (id et nom connus), c'est la MEME entree, completee", sameResource(hostOnly, { ...hostOnly, id: "proj-1", name: "vitrine" }) === true);
    check("manifeste : deux hotes differents, deux bases", sameResource(hostOnly, { kind: "neon-project", host: "ep-b.eu-central-1.aws.neon.tech" }) === false);
    check("manifeste : deux noms differents sur le meme hote ne sont pas confondus", sameResource({ ...hostOnly, name: "a" }, { ...hostOnly, name: "b" }) === false);
    check("manifeste : un bucket du meme nom dans une autre juridiction reste une autre ressource", sameResource({ kind: "r2-bucket", name: "x", jurisdiction: "eu" }, { kind: "r2-bucket", name: "x" }) === false);
  }
  check("sans cle dans ce harnais (un collaborateur) : l'hote seul, la raison dite, aucune requete", keyless?.resolved === false && keyless.ours === true && keyless.entry?.fields.host === hostOf(url) && /no provider key/.test(keyless.reason ?? "") && neon.calls.length === calls, JSON.stringify(keyless));

  // L'inventaire d'un projet : ce que dit son manifeste, la base que designe SA PROPRE connexion
  // (le seul fait qui ne depend d'aucun nom), puis le nom. Une base du meme nom que le projet
  // mais qui n'est pas celle de sa connexion n'est PAS confirmee.
  const keyed = await open(neon, dir); // the module is a singleton: the last opening configures it
  const blogUrl = await neonModule.connection(await neonModule.findDatabase("blog"), { pooled: true });
  const viaHost = await facade.inventory(keyed, { project: "autre-nom", env: { DATABASE_URL: url } });
  check("inventaire : la base se retrouve par l'hote de la connexion du projet, quel que soit son nom", viaHost.checked === true && viaHost.databases.length === 1 && viaHost.databases[0].id === p.id && viaHost.databases[0].source === "connection" && viaHost.databases[0].confirmed === true && viaHost.databases[0].residency === "aws-eu-central-1", JSON.stringify(viaHost));
  check("inventaire : de la connexion, seul l'hote sort", viaHost.connection.host === hostOf(url) && !JSON.stringify(viaHost).includes(FAKE_PASSWORD) && !JSON.stringify(viaHost).includes("postgresql://"));
  const trap = await facade.inventory(keyed, { project: "vitrine", env: { DATABASE_URL: blogUrl } });
  const byId = Object.fromEntries(trap.databases.map((d) => [d.name, d]));
  check("inventaire : une base du MEME NOM que le projet, mais qui n'est pas celle de sa connexion, n'est pas confirmee", byId.blog?.confirmed === true && byId.blog.source === "connection" && byId.vitrine?.confirmed === false && byId.vitrine.source === "name", JSON.stringify(trap.databases));
  const noUrl = await facade.inventory(keyed, { project: "vitrine", env: {} });
  check("inventaire : sans connexion dans le projet, le nom seul, et c'est dit", noUrl.connection.found === false && noUrl.databases.length === 1 && noUrl.databases[0].source === "name" && noUrl.databases[0].confirmed === true);
  mkdirSync(join(dir, ".hypervibe"), { recursive: true });
  writeFileSync(join(dir, ".hypervibe", "resources.json"), JSON.stringify({ version: 1, resources: [{ kind: "neon-project", id: p.id, name: "vitrine", fields: { region: "aws-eu-central-1" } }] }));
  const keyless2 = await facade.openDb({ projectDir: dir, module: neonModule, fetchImpl: neon.fetch, credential: () => { throw Object.assign(new Error("no provider key in this harness"), { code: EXIT.NOT_CONFIGURED }); } });
  const asked = neon.calls.length;
  const unchecked = await facade.inventory(keyless2, { project: "vitrine", env: { DATABASE_URL: url } });
  check("inventaire sans cle : ce que dit le manifeste est rendu, NON confirme, et c'est dit (checked: false), sans aucune requete", unchecked.checked === false && /no provider key/.test(unchecked.reason ?? "") && unchecked.databases.length === 1 && unchecked.databases[0].id === p.id && unchecked.databases[0].confirmed === false && neon.calls.length === asked, JSON.stringify(unchecked));
  const unlocked = await thrown(() => facade.inventory({ ...keyed, module: { ...neonModule, findDatabase: async () => { throw Object.assign(new Error("vault locked"), { code: EXIT.LOCKED }); } } }, { project: "vitrine", env: {} }));
  check("inventaire, coffre ferme : le code remonte (on ouvre, puis on relance), jamais « non verifie »", unlocked?.code === EXIT.LOCKED);

  // Une lecture des copies par IDENTIFIANT : la cible d'une sauvegarde garde l'identifiant de
  // sa base, dont le nom peut differer de celui du projet.
  const byIdent = await cli(neon, dir, ["copies", "--id", p.id]);
  check("copies --id : la base est retrouvee par son identifiant, et nommee", byIdent.code === 0 && byIdent.out.database?.id === p.id && byIdent.out.database.name === "vitrine" && Array.isArray(byIdent.out.copies), JSON.stringify(byIdent.out).slice(0, 200));
  // Bêta 3.5.0 (16/11/2026) : la copie principale comptée parmi les copies, et
  // « copies » sans argument qui cherchait une base nommée « undefined ».
  check("copies : la copie principale (la base elle-meme) dite a part, jamais comptee parmi les copies", byIdent.code === 0 && typeof byIdent.out.main?.name === "string" && !byIdent.out.copies.some((c) => c.main === true || c.name === byIdent.out.main.name), JSON.stringify(byIdent.out).slice(0, 300));
  const bare = await cli(neon, dir, ["copies"]);
  check("copies sans nom ni --id : l'usage, jamais une base nommee « undefined »", bare.code === EXIT.ERROR && /Usage: db\.mjs copies <project> \| --id/.test(JSON.stringify(bare)) && !/undefined/.test(JSON.stringify(bare)), JSON.stringify(bare).slice(0, 300));
  const noSuch = await cli(neon, dir, ["copies", "--id", "inconnue-123"]);
  check("copies --id : un identifiant que la liste LUE ne porte pas : absente (code 4)", noSuch.code === EXIT.NOT_FOUND, `code ${noSuch.code}`);
  neon.fail = { "GET /projects": 500 };
  const unread = await cli(neon, dir, ["copies", "--id", p.id]);
  check("copies --id : une liste illisible est une ERREUR, jamais « absente » (regle 5)", unread.code === EXIT.ERROR, `code ${unread.code}`);
  neon.fail = {};
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Regle 6 : les plafonds sont dits a UN endroit, et la consommation s'y compare ──");
{
  const neon = fakeNeon();
  const dir = project();
  neon.addProject("vitrine");
  neon.addProject("blog");
  await open(neon, dir);
  const q = await neonModule.quotas();
  const cap = neonModule.limits();
  check("le temps d'eveil et la periode lue sont rendus base par base (null quand le fournisseur ne les dit pas)", q.databases.every((d) => "awakeHours" in d && d.period && "start" in d.period));
  check("la consommation se lit base par base, dans les unites des plafonds", q.databases.length === 2 && q.databases[0].computeHours === 2 && q.databases[0].unread === false);
  check("les plafonds rendus sont ceux de limits(), avec leur date", JSON.stringify(q.ceilings) === JSON.stringify(cap.perDatabase) && q.checkedOn === cap.checkedOn);
  check("un plan qu'on ne peut pas determiner : les plafonds sont montres, par prudence", q.plan === "unknown" && q.ceilingsApply === true);
  {
    const paid = fakeNeon({ organisations: [{ id: "org-p", name: "Payante", plan: "launch" }] });
    paid.addProject("boutique", { orgId: "org-p" });
    await open(paid, dir);
    const pq = await neonModule.quotas();
    check("un plan payant : la consommation sans plafond", pq.plan === "launch" && pq.ceilingsApply === false);
    check("... et le nom du plan tel que l'ecrit le fournisseur, pour ce que montre /quotas (D3)", pq.planName === "Launch" && q.planName === null, JSON.stringify({ plan: pq.plan, planName: pq.planName, inconnu: q.planName }));
    const free = fakeNeon({ organisations: [{ id: "org-f", name: "Gratuite", plan: "free" }] });
    free.addProject("vitrine", { orgId: "org-f" });
    await open(free, dir);
    check("le plan gratuit : les plafonds s'appliquent", (await neonModule.quotas()).ceilingsApply === true);
    await open(neon, dir);
  }
  check("le nombre de bases se compare au plafond du compte", q.account.databases === 2 && q.account.databasesMax === cap.perAccount.databases);
  neon.fail = { "GET /projects/": 500 };
  const partial = await neonModule.quotas();
  check("une base dont les compteurs ne se lisent pas est dite « non lue », jamais comptee a zero", partial.databases.every((d) => d.unread === true && d.computeHours === null));
  // The quota report exists in the person's and the administrator's harness only.
  const report = join(ROOT, "scripts", "quotas-fetch.mjs");
  if (existsSync(report)) {
    const src = readFileSync(report, "utf8");
    check("la mesure des quotas lit le volet base par la facade, sans nommer de fournisseur ni taper de plafond", /openDb\(/.test(src) && /db\.module\.quotas\(\)/.test(src) && !/console\.neon\.tech|LIMITS\.neon/.test(src));
    // Toutes les cles AVANT la premiere requete : hors du bloc des cles, aucun service ne lit le
    // coffre, le registre ni un fichier, et les deux facades s'ouvrent avec leur cle deja lue.
    const [head, rest = ""] = src.split("// ─── Keys:");
    const [keys, tail = ""] = rest.split("// ─── End of the keys");
    const readers = /\b(readUserEnv|getSecret|loadAuthToken|vaultGetOptional|ensureResendFullAccessKey|openDb|openStorage|openHost|openClock)\(/;
    check("la mesure des quotas a son bloc des cles, et hors de lui aucun service ne lit rien lui-meme", keys !== "" && tail !== "" && !readers.test(head + tail), (head + tail).match(readers)?.[0]);
    // Three facades at least (the database, the storage, the host), and the clock where the report
    // reads it through its facade: each one opened in this block is opened with its key read.
    const opened = keys.match(/open(?:Db|Storage|Host|Clock)\(\{[^}]*\}/g) ?? [];
    check("les facades (base, stockage, hebergement, et l'horloge quand elle y est) s'y ouvrent avec leur cle deja lue (`eager`)", opened.length >= 3 && opened.every((o) => /eager: true/.test(o)), opened.filter((o) => !/eager: true/.test(o)).join(" | "));
    check("et les services ne partent qu'apres la lecture de toutes les cles", /await readEveryKey\(\);\s*const fetcherPromises = \[/.test(tail));
  }
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Regle 6, suite : ce que le module apporte aux regles ecrites dans les projets ──");
{
  const { createHash } = await import("node:crypto");
  const sha = (t) => createHash("sha256").update(t, "utf8").digest("hex").slice(0, 12);
  const brought = neonModule.rules();
  const reads = brought.find((r) => r.id === "db-egress-reads");
  const cap = neonModule.limits();
  check("la regle des lectures en base est une entree de catalogue (id, portee projet, texte)", reads?.scope === "project" && typeof reads.text === "string");
  check("ses chiffres sortent de limits() : aucun n'est tape", [cap.perDatabase.egressGB, cap.perDatabase.computeHours, cap.idleAfterSeconds * 2].every((n) => reads.text.includes(String(n))));
  // The wording of the corrective 3.4.16 (measures reported in R5c), with the
  // ceilings that enter it (5 GB, 100 h, 5 min): byte for byte the text projects already passed to
  // it hold; the 3.4.15 wording known by its fingerprint.
  const today = cap.perDatabase.egressGB === 5 && cap.perDatabase.computeHours === 100 && cap.idleAfterSeconds === 300;
  check("avec les plafonds qui entrent dans le texte, c'est a l'octet le texte de la corrective 3.4.16 ; celui de la 3.4.15 est reconnu", (!today || sha(reads.text) === "1a4be56b258d") && reads.previousShas.includes("2fc1acadc502"), sha(reads.text));
  check("une ancienne formulation n'est connue que par son empreinte", Array.isArray(reads.previousShas) && reads.previousShas.every((x) => /^[0-9a-f]{12}$/.test(x)) && !reads.previousTexts);
  const gone = brought.filter((r) => r.retired);
  check("une formulation retiree aussi : ses empreintes, jamais son texte", gone.length > 0 && gone.every((r) => r.textShas?.length > 0 && r.text === undefined));
  const { databaseRules, databaseWired } = await import(at("db", "project-rules.mjs"));
  const dir = project();
  check("un projet sans connexion ni paquet de base : pas de base branchee", (await databaseWired(dir)) === false);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "essai", dependencies: { [neonModule.driver().packages[0]]: "1.0.0" } }));
  check("le paquet que le module fait installer suffit a le dire", (await databaseWired(dir)) === true);
  check("les regles du module arrivent aux scripts qui ecrivent les CLAUDE.md", (await databaseRules(dir)).some((r) => r.id === "db-egress-reads"));
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Regle 7 : un acces remis a quelqu'un est borne a ce qu'il sert ──");
{
  const neon = fakeNeon();
  const dir = project();
  neon.addProject("vitrine", { orgId: "org-1" });
  neon.addProject("perso");
  await open(neon, dir);
  const first = await neonModule.projectAccess("vitrine");
  const secret = first.variables.find((v) => v.secret)?.value;
  check("une cle bornee au projet, avec l'identifiant de sa base", first.existing === false && Boolean(secret) && first.variables.some((v) => v.name === "NEON_PROJECT_ID" && !v.secret) && neon.state.keys[0].project_id === first.scope);
  const seen = await cli(neon, dir, ["access", "vitrine"]);
  check("la commande `access` decrit, sans jamais rendre de secret", seen.code === 0 && seen.out.inPlace === true && !JSON.stringify(seen.out).includes(secret) && !("variables" in seen.out));
  const again = await neonModule.projectAccess("vitrine");
  check("un acces en place n'est pas refait (le fournisseur ne remontre jamais une cle)", again.existing === true && again.variables.length === 0 && neon.state.keys.length === 1);
  const rotated = await neonModule.projectAccess("vitrine", { rotate: true });
  check("rotation : une NOUVELLE cle a cote de celle en service, jamais de revocation d'abord", rotated.existing === false && neon.state.keys.length === 2 && rotated.previousKeys === 1);
  const cleaned = await neonModule.removeProjectAccess("vitrine", { oldKeysOnly: true });
  check("puis les anciennes cles sont retirees, la plus recente gardee", cleaned.removed.length === 1 && cleaned.kept.length === 1 && neon.state.keys.length === 1);
  // Une cle posee avant Hypervibe Enterprise (2.5.0) porte son nom d'avant : elle reste celle du projet.
  neon.state.keys.splice(0, neon.state.keys.length, { ...neon.state.keys[0], name: "hvteam-vitrine" });
  const avant = await neonModule.projectAccess("vitrine");
  check("une cle sous son nom d'avant est celle du projet : ni doublee, ni renouvelee", avant.existing === true && avant.inPlace === true && neon.state.keys.length === 1);
  const relaye = await neonModule.projectAccess("vitrine", { rotate: true });
  const parti = await neonModule.removeProjectAccess("vitrine", { oldKeysOnly: true });
  check("... et une rotation la retire, une fois la neuve rangee", relaye.existing === false && parti.removed.includes("hvteam-vitrine") && neon.state.keys.length === 1 && !neon.state.keys[0].name.startsWith("hvteam-"), JSON.stringify(parti));
  const temp = await neonModule.projectAccess("vitrine", { rotate: true });
  await temp.takeBack();
  check("rangement impossible : la cle qui vient d'etre creee est reprise", neon.state.keys.length === 1);
  const refused = await cli(neon, dir, ["remove-access", "vitrine"]);
  check("retirer les acces demande le nom exact", refused.code === EXIT.ERROR && neon.state.keys.length === 1);
  const e = await thrown(() => neonModule.projectAccess("perso"));
  check("base hors d'une organisation : « non pris en charge » (code 6), avec sa procedure", e?.code === EXIT.UNSUPPORTED && typeof e.procedure === "string");
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Regle 7 : une cle bornee a un projet ne se fait qu'avec une cle PERSONNELLE (Neon) ──");
{
  // Vu sur une vraie organisation le 09/12/2026 : sa propre cle recoit un 404 « This endpoint
  // requires a personal API key », et les collaborateurs restaient sans preversion.
  const PERSO = "cle-personnelle-qui-ne-doit-jamais-sortir";
  const neon = fakeNeon({ keyKind: "organisation", personalKey: PERSO });
  const dir = project();
  neon.addProject("vitrine", { orgId: "org-1" });
  await open(neon, dir);
  const seule = await thrown(() => neonModule.projectAccess("vitrine"));
  check("cle d'organisation seule : une cle a ranger (code 7), jamais une panne du fournisseur", seule?.code === EXIT.NOT_CONFIGURED && seule.reason === "personal-key-needed" && neon.state.keys.length === 0, `${seule?.code} ${seule?.message}`);
  check("... avec sa procedure, et l'item ou la ranger", /SETUP\.md#project-access$/.test(seule?.procedure ?? "") && seule?.item === neonModule.meta.mintingSecret.item && seule?.field === neonModule.meta.mintingSecret.field, JSON.stringify({ procedure: seule?.procedure, item: seule?.item }));
  check("... et le message ne porte aucune cle", !String(seule?.message).includes(KEY) && !String(seule?.message).includes(PERSO));
  const absente = Object.assign(new Error("absente"), { code: EXIT.NOT_CONFIGURED, absent: true });
  await facade.openDb({ projectDir: dir, module: neonModule, credential: () => ({ apiKey: KEY }), mintingCredential: () => { throw absente; }, fetchImpl: neon.fetch });
  const sans = await thrown(() => neonModule.projectAccess("vitrine"));
  check("cle personnelle pas encore rangee : la cle de gestion est essayee, et le refus dit quoi ranger", sans?.code === EXIT.NOT_CONFIGURED && /no personal one is filed/.test(sans.message), sans?.message);
  const ferme = Object.assign(new Error("coffre ferme"), { code: EXIT.LOCKED });
  await facade.openDb({ projectDir: dir, module: neonModule, credential: () => ({ apiKey: KEY }), mintingCredential: () => { throw ferme; }, fetchImpl: neon.fetch });
  const clos = await thrown(() => neonModule.projectAccess("vitrine"));
  check("coffre ferme a la lecture de la cle personnelle : sa propre reponse, jamais « pas de cle »", clos?.code === EXIT.LOCKED, `${clos?.code} ${clos?.message}`);
  await facade.openDb({ projectDir: dir, module: neonModule, credential: () => ({ apiKey: KEY }), mintingCredential: () => PERSO, fetchImpl: neon.fetch });
  const from = neon.calls.length;
  const made = await neonModule.projectAccess("vitrine");
  check("cle personnelle rangee : la cle du projet est faite", made.existing === false && neon.state.keys.length === 1 && neon.state.keys[0].project_id === made.scope);
  const since = neon.calls.slice(from);
  const onKeys = since.filter((c) => /\/api_keys/.test(c.url));
  const others = since.filter((c) => !/\/api_keys/.test(c.url));
  check("... elle ne sert qu'aux cles de projet", onKeys.length > 0 && onKeys.every((c) => c.headers.Authorization === `Bearer ${PERSO}`));
  check("... le reste se fait avec la cle de gestion", others.length > 0 && others.every((c) => c.headers.Authorization === `Bearer ${KEY}`));
  const gone = await neonModule.removeProjectAccess("vitrine");
  check("... et elle retire aussi la cle du projet", gone.removed.length === 1 && neon.state.keys.length === 0);
  await facade.openDb({ projectDir: dir, module: neonModule, credential: () => ({ apiKey: KEY }), mintingCredential: () => "une-cle-d-organisation-rangee-a-sa-place", fetchImpl: neon.fetch });
  const fausse = await thrown(() => neonModule.projectAccess("vitrine"));
  check("une cle rangee a cette place qui n'est pas personnelle : dit comme telle", fausse?.code === EXIT.NOT_CONFIGURED && /was refused as not being one/.test(fausse.message), fausse?.message);
  const req = await cli(neon, dir, ["requirements"]);
  const asked = req.out.mintingCredential;
  check("requirements : la seconde cle est nommee la ou ce harnais range une cle (nulle part pour un collaborateur), avec sa fenetre et sa procedure", (await import(at("db", "credentials.mjs"))).KEPT_IN === "vault" ? asked?.item === neonModule.meta.mintingSecret.item && asked.vaultWindow.at(-1) === `${neonModule.meta.mintingSecret.field}:secret` && /#project-access$/.test(asked.procedure) : asked === null, JSON.stringify(asked));
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Ou la chaine d'un projet se cherche : un seul ordre ──");
{
  const dir = project();
  check("rien : null", resolveConnection({ projectDir: dir, env: {} }) === null);
  writeFileSync(join(dir, ".env.local"), "DATABASE_URL=postgres://local/db\n");
  check(".env.local seul : lu", resolveConnection({ projectDir: dir, env: {} })?.url === "postgres://local/db");
  writeFileSync(join(dir, ".env"), 'DATABASE_URL="postgres://env/db"\n');
  check(".env passe avant .env.local (c'est le seul que lit l'outil de schema)", resolveConnection({ projectDir: dir, env: {} })?.url === "postgres://env/db");
  check("l'environnement passe avant les fichiers", resolveConnection({ projectDir: dir, env: { DATABASE_URL: "postgres://process/db" } })?.source === "environment");
  check("hors d'un depot : le dossier et apps/web seulement, jamais un dossier parent (revue de la beta 3.5.0)", searchedFolders(join(dir, "packages", "db")).length === 2);
  mkdirSync(join(dir, ".git"), { recursive: true });
  const sous = join(dir, "packages", "db");
  check("un monorepo : apps/web est cherche, puis les dossiers parents jusqu'a la racine du depot", searchedFolders(dir)[1].replace(/\\/g, "/").endsWith("/apps/web") && searchedFolders(sous).includes(dir));
  check("jamais au-dessus de la racine du depot : la base d'un projet voisin ne repond pas", !searchedFolders(sous).includes(dirname(dir)) && !searchedFolders(dir).includes(dirname(dir)));
  check("hostOf ne rend que l'hote, et ne leve jamais", hostOf("postgres://u:p@h.exemple.fr/db") === "h.exemple.fr" && hostOf("pas une url") === null);
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── La facade ──");
{
  const neon = fakeNeon();
  const dir = project();
  const shipped = await facade.runCli(["providers"]);
  check("elle dit les modules livres", shipped.code === 0 && shipped.out.available.some((p) => p.provider === "neon"));
  const bad = await cli(neon, dir, ["inconnue"]);
  check("une commande inconnue : l'usage, code 1", bad.code === EXIT.ERROR && /Usage/.test(bad.out.error));
  neon.addProject("deja-la");
  const before = neon.calls.filter((c) => c.method === "POST").length;
  const recorded = await cli(neon, dir, ["record", "deja-la"]);
  check("record : une base EXISTANTE est consignee au manifeste, avec la residence que dit le fournisseur", recorded.code === 0 && recorded.out.manifest === "recorded" && recorded.out.database.residency === "aws-eu-central-1" && recorded.out.euResident === true, JSON.stringify(recorded.out));
  const nowhere = await cli(neon, dir, ["record", "jamais-creee"]);
  check("record : ne cree JAMAIS (un nom faux ne fait pas naitre une seconde base) : absente, code 4", nowhere.code === EXIT.NOT_FOUND && neon.calls.filter((c) => c.method === "POST").length === before);
  const calls = neon.calls.length;
  const toProduction = await cli(neon, dir, ["deliver", "deja-la", "--copy", "cleanup-2026-09-20"]);
  const mixed = await cli(neon, dir, ["deliver", "deja-la", "--copy", "cleanup-2026-09-20", "--targets", "production,preview"]);
  check("deliver : la connexion d'une COPIE n'est jamais ecrite en production, refusee avant toute lecture chez le fournisseur", toProduction.code === EXIT.ERROR && mixed.code === EXIT.ERROR && /--targets preview/.test(toProduction.out.error) && neon.calls.length === calls, JSON.stringify(toProduction.out));
  const req = await cli(neon, dir, ["requirements"]);
  const kept = (await import(at("db", "credentials.mjs"))).KEPT_IN;
  check("requirements : la fiche du module existe, une skill n'a pas a nommer le fournisseur pour y renvoyer", req.code === 0 && /SETUP\.md$/.test(req.out.setup) && existsSync(join(ROOT, req.out.setup)), req.out.setup);
  check("requirements : les arguments de la fenetre du coffre, la ou ce harnais range une cle (nulle part pour un collaborateur)", kept === "vault" ? req.out.vaultWindow?.includes("--fields") && req.out.vaultWindow.at(-1).endsWith(":secret") : req.out.vaultWindow === null, JSON.stringify(req.out.vaultWindow));
  check("requirements : un champ facultatif (un identifiant que la facade enregistre seule) n'est pas demande a la personne", !JSON.stringify(req.out.vaultWindow ?? []).includes(neonModule.meta.secret.fields.orgId));
  // Decision 14 (R3, C3): every field of the vault item, the identifier the facade records
  // included, which /start-hypervibe-code 8.b hands to the pipe that files the item in the organisation's vault.
  check("requirements : tous les champs de l'element du coffre, l'identifiant que la facade enregistre compris (decision 14)", kept === "vault" ? req.out.itemFields === `${neonModule.meta.secret.fields.apiKey}:secret,${neonModule.meta.secret.fields.orgId}:text` : req.out.itemFields === null, JSON.stringify(req.out.itemFields));
  const drv = neonModule.driver();
  check("le fichier client d'un projet est livre PAR le module, dans son dossier", [drv.clientFile].every((f) => f.startsWith("scripts/db/providers/") && existsSync(join(ROOT, f))));
  check("plus aucun gabarit generique n'ouvre de connexion pour un fournisseur", !existsSync(join(ROOT, "templates", "db", "index.ts")) && !existsSync(join(ROOT, "templates", "agent", "db.ts")));
  const noCopies = { ...neonModule, meta: { ...neonModule.meta, provider: "sans-copies", unsupported: { listCopies: "SETUP.md#backups" } }, listCopies: undefined, configure: neonModule.configure };
  neon.addProject("vitrine");
  const r = await facade.runCli(["copies", "vitrine", "--project-dir", dir], { module: noCopies, credential: () => ({ apiKey: KEY }), fetchImpl: neon.fetch });
  check("un fournisseur sans copies : « non pris en charge » (code 6) avec sa procedure, jamais une impasse", r.code === EXIT.UNSUPPORTED && r.out.procedure === "SETUP.md#backups");
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── La sauvegarde qu'un module apporte a l'horloge, vue par la facade ──");
{
  const neon = fakeNeon();
  const dir = project();
  const db = await open(neon, dir);
  const made = await facade.create(db, "vitrine", { residency: "aws-eu-central-1" });
  const t = await cli(neon, dir, ["backup-target", "vitrine"]);
  check("un module dont le job lit la cle du compte : la cible est l'identifiant de la base, rien d'autre, et il n'y a aucune cle a faire", t.code === 0 && t.out.issued === false && JSON.stringify(t.out.target) === JSON.stringify({ databaseId: made.database.id }) && t.out.values === undefined, JSON.stringify(t.out));
  const byId = await cli(neon, dir, ["backup-target", "un-autre-nom", "--id", made.database.id]);
  check("... par l'identifiant de la base, quand elle ne porte pas le nom du projet : la meme cible", byId.code === 0 && JSON.stringify(byId.out.target) === JSON.stringify({ databaseId: made.database.id }), JSON.stringify(byId.out));
  const noSuchId = await cli(neon, dir, ["backup-target", "vitrine", "--id", "un-identifiant-inconnu"]);
  check("... un identifiant que le fournisseur ne montre pas : absent (4), jamais la base qui porte seulement le nom du projet", noSuchId.code === EXIT.NOT_FOUND, JSON.stringify(noSuchId.out));
  const absent = await cli(neon, dir, ["backup-target", "nulle-part"]);
  check("... d'une base qui n'existe pas : absent (4), jamais une cible inventee", absent.code === EXIT.NOT_FOUND, JSON.stringify(absent.out));
  const r = await cli(neon, dir, ["remove-backup-access", "vitrine", "--confirm", "vitrine"]);
  check("... retirer une cle qu'il n'emet pas : non pris en charge (6), avec sa fiche", r.code === EXIT.UNSUPPORTED && /#backups$/.test(r.out.procedure ?? ""), JSON.stringify(r.out));
  check("le module dit de ces deux verbes qu'il ne les prend pas en charge, avec la meme fiche", /#backups$/.test(neonModule.meta.unsupported.backupAccess ?? "") && neonModule.meta.unsupported.backupAccess === neonModule.meta.unsupported.removeBackupAccess && typeof neonModule.backupAccess !== "function");
  // A provider whose backups are copies of the project (read and copied back from where they are)
  // puts nothing back by a pass: its list and its restoration answer for themselves, with the
  // section of its sheet that says how its backups come back, and nothing is asked of a clock.
  const listed = await cli(neon, dir, ["restore-backup", "vitrine"]);
  const put = await cli(neon, dir, ["restore-backup", "vitrine", "--copy", "bk-vitrine-a-2026-10-03"]);
  check("remettre une copie chez un fournisseur dont les sauvegardes sont des copies du projet : non pris en charge (6), avec la section de sa fiche, pour la liste comme pour la remise", listed.code === EXIT.UNSUPPORTED && put.code === EXIT.UNSUPPORTED && /#restore$/.test(listed.out.procedure ?? "") && /#restore$/.test(put.out.procedure ?? ""), JSON.stringify([listed.out, put.out]));
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── L'export garde hors du fournisseur : un role qui ne fait que lire (Neon) ──");
{
  const neon = fakeNeon();
  const dir = project();
  const db = await open(neon, dir);
  const made = await facade.create(db, "vitrine", { residency: "aws-eu-central-1" });
  const id = made.database.id;
  const written = () => neon.state.sql.filter((q) => JSON.stringify(q.body).match(/create role|drop role|grant |revoke /i));
  check("le module porte l'export, et dit que ses propres copies existent a cote (l'export vient en plus, hors du fournisseur)", typeof neonModule.exportAccess === "function" && typeof neonModule.removeExportAccess === "function" && /#backups$/.test(neonModule.meta.ownBackups?.procedure ?? "") && neonModule.meta.unsupported.exportAccess === undefined && neonModule.meta.unsupported.removeExportAccess === undefined);
  const looked = await neonModule.exportAccess(made.database, { inspect: true });
  check("inspect : rien n'est fait, rien n'existe encore, aucune autorite a emporter, et le poids de la base est lu la ou elle est", looked.existing === false && looked.values === null && looked.authority === null && looked.sizeBytes === 12 * 1024 * 1024 && written().length === 0 && neon.roles(id).size === 0, JSON.stringify({ ...looked, takeBack: undefined }));
  const first = await neonModule.exportAccess(made.database).catch((e) => ({ thrown: e }));
  const url = new URL(first.values?.url ?? "postgresql://x@y/z");
  const role = neon.roles(id).get("hv_export");
  check("un role hv_export, sur l'hote direct de la base (jamais le repartiteur), dans sa base, en TLS exige",
    !first.thrown && first.existing === false && Boolean(role) && url.username === "hv_export" && url.hostname === `ep-${id}.eu-central-1.aws.neon.tech` && url.pathname === "/neondb" && url.searchParams.get("sslmode") === "require" && [...url.searchParams.keys()].length === 1, first.thrown?.message ?? first.values?.url?.replace(/:[^:@/]+@/, ":***@"));
  check("... qui ne fait que lire : transactions en lecture seule, le schema public, ses tables d'aujourd'hui et celles que le proprietaire creera",
    role?.readOnly === true && ["usage:public", "select:tables", "default:select:owner"].every((g) => role.grants.has(g)) && role.grants.size === 3, JSON.stringify(role ? [...role.grants] : null));
  const password = decodeURIComponent(url.password);
  check("son mot de passe est tire ici (32 caracteres), et ne part que vers l'hote de la base, jamais vers l'API de gestion",
    /^[A-Za-z0-9_-]{32}$/.test(password) && role?.password === password && !neon.calls.filter((c) => !c.url.endsWith("/sql")).some((c) => `${c.url}${c.body ?? ""}`.includes(password)) && neon.state.sql.filter((q) => JSON.stringify(q.body).includes(password)).every((q) => q.host === `ep-${id}.eu-central-1.aws.neon.tech`));
  check("... cree avec ses droits en un seul envoi : tout ou rien", written().length === 1 && Array.isArray(written()[0].body.queries) && written()[0].body.queries.length === 5);
  const again = await neonModule.exportAccess(made.database);
  check("un role en place n'est jamais relu : il est la ou il a ete range, rien n'est refait", again.existing === true && again.values === null && written().length === 1 && neon.roles(id).size === 1);
  const rotated = await neonModule.exportAccess(made.database, { rotate: true });
  check("rotate : un autre role a cote, l'ancien reste en service tant que le nouveau n'est pas range", new URL(rotated.values.url).username === "hv_export_2" && rotated.previousKeys === 1 && neon.roles(id).has("hv_export") && neon.roles(id).has("hv_export_2"));
  const old = await neonModule.removeExportAccess(made.database, { oldKeysOnly: true });
  check("les anciens retires une fois le nouveau range, le dernier garde", old.removed.length === 1 && /hv_export$/.test(old.removed[0]) && /hv_export_2$/.test(old.kept[0] ?? "") && [...neon.roles(id).keys()].join() === "hv_export_2");
  const third = await neonModule.exportAccess(made.database, { rotate: true });
  const beforeTakeBack = written().length;
  await third.takeBack();
  const afterOne = written().length;
  await third.takeBack().catch(() => {});
  check("takeBack : le role de cet appel repart, une fois, et seulement lui", [...neon.roles(id).keys()].join() === "hv_export_2" && afterOne === beforeTakeBack + 1 && written().length === afterOne);
  const all = await neonModule.removeExportAccess(made.database);
  check("tout retirer : plus aucun role d'export, et rien d'autre", all.removed.length === 1 && neon.roles(id).size === 0);
  neon.state.sizeUnread = true;
  const unread = await neonModule.exportAccess(made.database, { inspect: true });
  check("une base qui ne dit pas son poids : nul, jamais un chiffre invente", unread.sizeBytes === null && unread.existing === false);
  neon.state.sizeUnread = false;
  neon.fail = { "GET /projects": 500 };
  const down = await thrown(() => neonModule.exportAccess(made.database));
  check("un fournisseur qui ne repond pas : une erreur, aucun role fait", Boolean(down) && neon.roles(id).size === 0, down?.message);
  neon.fail = {};
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Une base confiee d'un compte a une organisation (lot 7, etape 4d) ──");
{
  // The person's account (their own organisation at the provider) asks; the organisation's
  // account receives. One copy of the provider plays both, seen from each side in turn: what
  // the key lists is what that side sees.
  const neon = fakeNeon({ organisations: [{ id: "org-perso", name: "Perso" }] });
  const brought = neon.addProject("atelier", { orgId: "org-perso" });
  const dir = project();
  const person = await open(neon, dir);
  const asked = await facade.requestTransfer(person, "atelier");
  check("la demande part, avec son identifiant et son echeance, rendus a l'appelant seul", typeof asked.requestId === "string" && asked.requestId.length > 8 && typeof asked.expiresAt === "string" && asked.database.id === brought.id);
  check("... et rien n'a bouge : la base reste sur le compte de la personne", brought.org_id === "org-perso");
  const posts = () => neon.calls.filter((c) => c.method === "POST" && c.url.includes("/transfer_requests")).length;
  const before = posts();
  const absent = await thrown(() => facade.requestTransfer(person, "inconnue"));
  check("une base introuvable : 4, apres une recherche qui a eu lieu, et aucune demande", absent?.code === EXIT.NOT_FOUND && posts() === before);
  const misnamed = await thrown(() => neonModule.requestTransfer({ id: brought.id, name: "autre-nom" }));
  check("une base qui ne porte pas le nom qu'on lui donne : refusee, aucune demande", misnamed?.code === EXIT.ERROR && /not "autre-nom"/.test(misnamed.message) && posts() === before);
  const brief = await thrown(() => facade.requestTransfer(person, "atelier", { ttlSeconds: 30 }));
  const endless = await thrown(() => facade.requestTransfer(person, "atelier", { ttlSeconds: 8 * 86400 }));
  check("une demande dure entre une minute et une semaine : hors de ces bornes, refusee, aucune demande", brief?.code === EXIT.ERROR && endless?.code === EXIT.ERROR && posts() === before);
  const unreadable = await thrown(() => neonModule.requestTransfer({ id: "../projects", name: "atelier" }));
  check("... et une base designee par un identifiant illisible aussi", unreadable?.code === EXIT.ERROR && posts() === before);
  const far = neon.addProject("outre-atlantique", { orgId: "org-perso", region: "aws-us-east-2" });
  const farAsked = await facade.requestTransfer(person, "outre-atlantique");
  const second = neon.addProject("vitrine", { orgId: "org-perso" });
  const third = await facade.requestTransfer(person, "vitrine");

  // Now the organisation's side.
  neon.state.organisations = [{ id: "org-equipe", name: "Equipe" }];
  const db = await open(neon, project());
  const puts = () => neon.calls.filter((c) => c.method === "PUT").length;
  const unreadRequest = await thrown(() => neonModule.acceptTransfer({ databaseId: brought.id, requestId: "x", scope: "org-equipe" }));
  const unreadBase = await thrown(() => neonModule.acceptTransfer({ databaseId: "../projects", requestId: asked.requestId, scope: "org-equipe" }));
  const nobody = await thrown(() => neonModule.acceptTransfer({ databaseId: brought.id, requestId: asked.requestId }));
  check("une demande ou une base illisible, ou aucune organisation qui recoit : refus, rien n'est accepte", unreadRequest?.code === EXIT.ERROR && unreadBase?.code === EXIT.ERROR && nobody?.code === EXIT.ERROR && puts() === 0 && brought.org_id === "org-perso");
  const got = await facade.acceptTransfer(db, { databaseId: brought.id, requestId: asked.requestId });
  check("l'organisation la recoit dans la partie du compte qu'elle a reglee, relue chez le fournisseur", got.state === "accepted" && got.scope === "org-equipe" && brought.org_id === "org-equipe" && got.database.id === brought.id && got.database.residency === "aws-eu-central-1" && got.euResident === true, JSON.stringify(got));
  const again = await facade.acceptTransfer(db, { databaseId: brought.id, requestId: asked.requestId });
  check("une relance apres un succes : deja la, rien n'est accepte deux fois", again.state === "already-here");
  const farGot = await facade.acceptTransfer(db, { databaseId: far.id, requestId: farAsked.requestId });
  check("... une base hors de l'UE recue, sa residence dite telle que le fournisseur la donne", farGot.state === "accepted" && farGot.database.residency === "aws-us-east-2" && farGot.euResident === false && far.org_id === "org-equipe", JSON.stringify(farGot));

  const expired = await thrown(() => facade.acceptTransfer(db, { databaseId: second.id, requestId: "tr999-0000-4000-8000-000000000000" }));
  check("une demande expiree, deja acceptee ou etrangere : 4, et la personne en emet une autre", expired?.code === EXIT.NOT_FOUND && /asks again/.test(expired.message) && second.org_id === "org-perso");
  neon.state.refusesTransfersInto = "org-equipe";
  const refused = await thrown(() => facade.acceptTransfer(db, { databaseId: second.id, requestId: third.requestId }));
  check("une organisation qui ne peut pas la recevoir : refus dit, la base reste ou elle est", refused?.code === EXIT.ERROR && /this organisation cannot receive it/.test(refused.message) && second.org_id === "org-perso");
  neon.state.refusesTransfersInto = null;
  neon.state.lostTransfers = true;
  const lost = await thrown(() => facade.acceptTransfer(db, { databaseId: second.id, requestId: third.requestId }));
  check("une acceptation repondue et jamais appliquee : jamais dite recue (relue)", lost?.code === EXIT.ERROR && /not said received/.test(lost.message));
  neon.state.lostTransfers = false;

  const twoOrgs = fakeNeon({ organisations: [{ id: "org-a", name: "A" }, { id: "org-b", name: "B" }] });
  const elsewhere = twoOrgs.addProject("atelier", { orgId: "org-perso" });
  const undecided = await open(twoOrgs, project());
  const unsettled = await thrown(() => facade.acceptTransfer(undecided, { databaseId: elsewhere.id, requestId: "tr1-0000-4000-8000-000000000000" }));
  check("une partie du compte non reglee : refus avant tout geste, jamais la premiere de la liste", unsettled?.code === EXIT.ERROR && /not settled/.test(unsettled.message) && !twoOrgs.calls.some((c) => c.method === "PUT"));
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Revue finale 2.2 : wire-client chez un fournisseur sans fichier de soutien ──");
{
  const neon = fakeNeon();
  const dir = project();
  mkdirSync(join(dir, "src", "server", "db"), { recursive: true });
  writeFileSync(join(dir, "src", "server", "db", "index.ts"), "// le client de T3\n");
  const config = 'export default { dbCredentials: { url: env.DATABASE_URL } };\n';
  writeFileSync(join(dir, "drizzle.config.ts"), config);
  const r = await facade.runCli(["wire-client", "--project-dir", dir], { module: neonModule, credential: () => { throw Object.assign(new Error("aucune cle"), { code: EXIT.NOT_CONFIGURED }); }, fetchImpl: neon.fetch });
  check("le client du module, rien d'autre : aucun fichier de soutien, la config intacte, rien de laisse, aucune cle ni requete", r.code === 0 && readFileSync(join(dir, "src", "server", "db", "index.ts"), "utf8") === readFileSync(join(ROOT, neonModule.driver().clientFile), "utf8") && r.out.support.length === 0 && r.out.config === null && r.out.left.length === 0 && readFileSync(join(dir, "drizzle.config.ts"), "utf8") === config && neon.calls.length === 0, JSON.stringify(r.out));
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Bêta 2 (26/11) : le pilote d'un autre module, resté dans package.json ──");
{
  const neon = fakeNeon();
  const dir = project();
  mkdirSync(join(dir, "src", "server", "db"), { recursive: true });
  writeFileSync(join(dir, "src", "server", "db", "index.ts"), "// le client de T3\n");
  const others = [];
  for (const name of readdirSync(join(ROOT, "scripts", "db", "providers"))) {
    try {
      const m = await import(pathToFileURL(join(ROOT, "scripts", "db", "providers", name, "index.mjs")).href);
      for (const pkg of m.driver?.().packages ?? []) if (!neonModule.driver().packages.includes(pkg)) others.push(pkg);
    } catch {
      // passed over, as the facade does
    }
  }
  const stale = others[0];
  writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies: { [stale]: "^1.0.0", [neonModule.driver().packages[0]]: "^1.0.0" } }));
  const noKey = { module: neonModule, credential: () => { throw Object.assign(new Error("aucune cle"), { code: EXIT.NOT_CONFIGURED }); }, fetchImpl: neon.fetch };
  const r = await facade.runCli(["wire-client", "--project-dir", dir], noKey);
  check("wire-client dit le pilote d'un autre module que plus rien n'importe, et ne le retire pas", r.code === 0 && JSON.stringify(r.out.formerDrivers) === JSON.stringify([stale]) && /pnpm remove/.test(r.out.formerDriversNote ?? "") && JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).dependencies[stale] !== undefined, JSON.stringify(r.out));
  writeFileSync(join(dir, "src", "server", "autre.ts"), `import x from "${stale}";\n`);
  const used = await facade.runCli(["wire-client", "--project-dir", dir], noKey);
  check("... et se tait quand un fichier de src/ l'importe encore", used.code === 0 && used.out.formerDrivers === undefined, JSON.stringify(used.out));
  rmSync(dir, { recursive: true, force: true });
}

console.log("\n── Revue finale 2.17 : /quotas borne chaque service, et les clients chaque requete ──");
{
  // A network that never answers, and gives up only when the request's signal says so; and an
  // answer that starts and never ends, its body cut by that same signal. `within` never waits more
  // than three seconds: without a delay of their own, the old clients hang, and the check fails.
  const stalled = (url, init = {}) => new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal.reason ?? Object.assign(new Error("aborted"), { name: "AbortError" }))));
  const endless = (url, init = {}) => Promise.resolve(new Response(new ReadableStream({ start(c) { init.signal?.addEventListener("abort", () => c.error(init.signal.reason)); } }), { status: 200 }));
  const within = (p, ms = 3000) => {
    let timer;
    return Promise.race([p.then((value) => ({ value }), (error) => ({ error })), new Promise((r) => { timer = setTimeout(() => r({ hung: true }), ms); })]).finally(() => clearTimeout(timer));
  };
  const report = join(ROOT, "scripts", "quotas-fetch.mjs");
  if (existsSync(report)) {
    // The report can be imported: it only runs when launched.
    const q = await import(pathToFileURL(report).href);
    const started = Date.now();
    const never = await within(q.safeRun("db", () => new Promise(() => {}), 50));
    check("un service qui ne repond jamais : « Delai depasse » dans sa borne, indisponible, et le rapport part", never.value?.available === false && /^Délai dépassé/.test(never.value?.note ?? "") && Date.now() - started < 2000, JSON.stringify(never));
    // Bêta 3.5.0 (16/11/2026) : au premier lancement, une lecture synchrone (une clé lue
    // à son premier usage) tenait tout le processus, et le budget de chaque service courait pendant ce
    // temps : cinq services sur six en « délai dépassé », leurs réponses arrivées. Le temps où le
    // processus était tenu ne compte plus : un service qui répond juste après un tel arrêt répond.
    const held = await within(q.safeRun("clock", async () => {
      const t = Date.now();
      while (Date.now() - t < 700) { /* une lecture synchrone qui tient le processus */ }
      await new Promise((r) => setTimeout(r, 20));
      return { service: "clock", available: true, metrics: [], note: null };
    }, 200));
    check("un service tenu par une lecture synchrone plus longue que sa borne, puis qui répond, n'est pas « Délai dépassé »", held.value?.available === true, JSON.stringify(held));
    const src = readFileSync(report, "utf8");
    check("la base a la borne longue (elle lit les compteurs de chaque base), et toutes deux tiennent sous les deux minutes d'une commande", /safeRun\("db", fetchDatabase, LONG_BUDGET_MS\)/.test(src) && q.LONG_BUDGET_MS > q.BUDGET_MS && q.LONG_BUDGET_MS <= 90000);
    // 2.12, by behaviour: a provider that gives no compute hours, a database paused.
    const paused = { displayName: "Essai", provider: "essai", module: { quotas: async () => ({ provider: "essai", checkedOn: "2026-09-23", plan: "unknown", ceilingsApply: true, organisation: null, account: { databases: 1, databasesMax: 2 }, databases: [{ name: "vitrine", paused: true, unread: false, storageGB: 0.01, computeHours: null, egressGB: null }, { name: "atelier", paused: false, unread: false, storageGB: 0.02, computeHours: null, egressGB: null }], ceilings: { storageGB: 0.5, computeHours: null, egressGB: 5 }, note: "Paused: vitrine." }) } };
    const line = await q.fetchDatabase({ value: paused });
    check("revue finale 2.12 : un plafond que le fournisseur n'a pas n'est jamais ecrit « null », un compteur absent jamais montre a zero, et la note du module (la base en pause) est relayee", !/null/.test(line.note) && /0\.5 GB storage · 5 GB egress/.test(line.note) && /Paused: vitrine/.test(line.note) && line.breakdown?.every((b) => b.computeH === null && b.egressGB === null), JSON.stringify(line));
    // D3 (releve par R5, fait en R6) : la formule dite par le nom que lui donne le module, jamais par
    // l'identifiant que rend son API.
    const paid = { displayName: "Essai", provider: "essai", module: { quotas: async () => ({ provider: "essai", checkedOn: "2026-10-25", plan: "launch", planName: "Launch", ceilingsApply: false, organisation: null, account: { databases: 1, databasesMax: null }, databases: [{ name: "boutique", paused: false, unread: false, storageGB: 0.01, computeHours: 1, egressGB: 0.1 }], ceilings: { storageGB: null, computeHours: null, egressGB: null } }) } };
    const named = await q.fetchDatabase({ value: paid });
    check("D3 : la formule dite par son nom (planName), jamais par l'identifiant du fournisseur", /Plan Launch détecté/.test(named.note) && !/Plan launch/.test(named.note), named.note);
  }
  const { managementApi } = await import(at("db", "providers", "supabase", "api.mjs"));
  const sbLate = await within(managementApi({ token: "jeton-de-recette", fetchImpl: stalled, timeoutMs: 50 }).organizations());
  const sbCut = await within(managementApi({ token: "jeton-de-recette", fetchImpl: endless, timeoutMs: 50 }).organizations());
  check("Supabase : une requete sans reponse echoue dans son delai, et dit le delai", /in time/.test(sbLate.error?.message ?? ""), JSON.stringify(sbLate));
  check("Supabase : une reponse coupee par le delai est un echec, jamais une reponse vide", /in time/.test(sbCut.error?.message ?? ""), JSON.stringify(sbCut));
  const { serverlessSql } = await import(at("db", "providers", "postgres", "scaleway.mjs"));
  const db = "00000000-0000-4000-8000-000000000000";
  const pgLate = await within(serverlessSql({ secretKey: "cle-de-recette", fetchImpl: stalled, timeoutMs: 50 }).getDatabase("fr-par", db));
  const pgCut = await within(serverlessSql({ secretKey: "cle-de-recette", fetchImpl: endless, timeoutMs: 50 }).getDatabase("fr-par", db));
  check("Scaleway (base) : une requete sans reponse echoue dans son delai, et dit le delai", /in time/.test(pgLate.error?.message ?? ""), JSON.stringify(pgLate));
  check("Scaleway (base) : une reponse coupee par le delai est un echec, jamais une reponse vide", /in time/.test(pgCut.error?.message ?? ""), JSON.stringify(pgCut));
  // C4 (relevé par R2, fait en R3) : le module Neon lisait sa réponse par res.json() sous le même
  // signal, et une réponse coupée y devenait une réponse vide au statut 200 : une liste lue vide.
  const neonModule = await import(at("db", "providers", "neon", "index.mjs"));
  const brokenBody = () => Promise.resolve(new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"projects":[')); c.error(new TypeError("terminated")); } }), { status: 200 }));
  const neonWith = (fetchImpl) => {
    neonModule.configure({ credential: () => ({ apiKey: "cle-de-recette" }), options: { timeoutMs: 50 }, fetchImpl });
    return within(neonModule.listDatabases());
  };
  const neonCut = await neonWith(endless);
  check("Neon : une reponse coupee par le delai est un echec qui dit le delai, jamais une liste vide (C4)", /in time/.test(neonCut.error?.message ?? "") && !neonCut.value, JSON.stringify(neonCut));
  const neonLate = await neonWith(stalled);
  check("Neon : une requete sans reponse echoue dans son delai (C4)", /timeout/.test(neonLate.error?.message ?? ""), JSON.stringify(neonLate));
  const neonBroken = await neonWith(brokenBody);
  check("Neon : une reponse coupee par le reseau est un echec aussi, jamais une liste vide (C4)", /cut before its end/.test(neonBroken.error?.message ?? "") && !neonBroken.value, JSON.stringify(neonBroken));
  // D1 (releve par R5, fait en R6) : le module Neon lisait sa cle dans le try de sa requete, comme
  // celui de l'hebergeur : un coffre ferme y devenait « Neon did not answer » (1), et aucune skill ne
  // proposait la fenetre du coffre. L'organisation est donnee : la premiere lecture de la cle est
  // alors celle de la requete elle-meme.
  let asked = 0;
  neonModule.configure({
    credential: () => {
      throw Object.assign(new Error("verrouille"), { code: 2 });
    },
    options: { timeoutMs: 50, orgId: "org-de-recette" },
    fetchImpl: (...a) => {
      asked += 1;
      return stalled(...a);
    },
  });
  const neonLocked = await within(neonModule.listDatabases());
  check("Neon : un coffre ferme rencontre par une requete est dit tel quel (2), jamais « Neon did not answer », et rien n'est demande au fournisseur (D1)", neonLocked.error?.code === 2 && asked === 0, JSON.stringify(neonLocked.error?.message ?? neonLocked));
}

console.log(`\n${checks - failures}/${checks} verifications`);
// Beta 2 (26/11/2026): setup-db.mjs replaced without a word a database already wired at
// another provider. The rule it stops on, read here without any provider.
{
  const dir = mkdtempSync(join(tmpdir(), "hv-db-wired-"));
  try {
    const mine = { ownsHost: (h) => h.endsWith(".mine.example") };
    writeFileSync(join(dir, ".env"), "DATABASE_URL=postgresql://u:secret@db.other.example/app\n");
    check("une base déjà branchée chez un autre fournisseur est dite, par son hôte seul (26/11)", wiredElsewhere(dir, mine) === "db.other.example");
    writeFileSync(join(dir, ".env"), 'DATABASE_URL="postgresql://u:secret@ep-1.mine.example/app"\n');
    check("... une base de ce fournisseur ne l'est pas (setup-db relancé sur sa propre base)", wiredElsewhere(dir, mine) === null);
    check("... ni un module qui ne sait pas dire, ni un projet sans .env", wiredElsewhere(dir, {}) === null && wiredElsewhere(join(dir, "absent"), mine) === null);
    // Bêta 4 (12/2026) : le premier /add-db d'un projet neuf s'arrêtait sur l'adresse que /bootstrap
    // pose lui-même en attendant la vraie base.
    writeFileSync(join(dir, ".env"), "DATABASE_URL=postgresql://placeholder:placeholder@localhost:5432/placeholder\n");
    check("... ni l'adresse d'attente que /bootstrap pose sur cet ordinateur : ce n'est la base de personne", wiredElsewhere(dir, mine) === null);
    writeFileSync(join(dir, ".env"), 'DATABASE_URL="postgresql://moi:secret@127.0.0.1:5432/essai"\n');
    check("... ni une base de cet ordinateur (127.0.0.1), qu'aucun site en ligne ne lit", wiredElsewhere(dir, mine) === null);
    writeFileSync(join(dir, ".env"), "DATABASE_URL=postgresql://u:secret@localhost.other.example/app\n");
    check("... mais un hôte qui commence seulement par « localhost » reste celui d'un autre fournisseur", wiredElsewhere(dir, mine) === "localhost.other.example");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (failures) {
  console.error(`${failures} ECHEC(S)`);
  process.exit(1);
}
