#!/usr/bin/env node
// test-pg-wire.mjs - Recette of the harness's own PostgreSQL client (scripts/db/pg-wire.mjs),
// against a server that lives in memory (fixtures/fake-pg.mjs) and against the example RFC 7677
// publishes for SCRAM-SHA-256. No network beyond this machine, no real database.
//
//   node tests/test-pg-wire.mjs

import { createHash, createHmac } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...p) => pathToFileURL(join(ROOT, "scripts", ...p)).href;
const { connect, parseConnection, passwordMayTravel, pgExecutor, scramFinal, scramVerifier, PgError } = await import(at("db", "pg-wire.mjs"));
const { fakePg } = await import(at("..", "tests", "fixtures", "fake-pg.mjs"));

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
// Every message the client ever produced, to check that none of them carries a password.
const said = [];
const note = (e) => {
  if (e) said.push(String(e.message ?? e));
  return e;
};

console.log("── SCRAM-SHA-256 : l'exemple publie par la RFC 7677 ──");
{
  const { clientFinal, serverSignature } = scramFinal({
    password: "pencil",
    clientFirstBare: "n=user,r=rOprNGfwEbeRWgbNEkqO",
    serverFirst: "r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096",
  });
  check("la preuve du client est celle de la RFC", clientFinal === "c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,p=dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=", clientFinal);
  check("et la signature attendue du serveur aussi", serverSignature === "6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=", serverSignature);
  const e = await thrown(() => scramFinal({ password: "x", clientFirstBare: "n=,r=abc", serverFirst: "r=zzz,s=AAAA,i=4096" }));
  check("un defi dont le nonce ne prolonge pas celui du client : refuse", e instanceof PgError);
  // What PostgreSQL keeps for the RFC's password: the server's side of the same exchange.
  const verifier = scramVerifier("pencil", { salt: Buffer.from("W22ZaJ0SNY7soEsUEjb6gQ==", "base64"), iterations: 4096 });
  const m = /^SCRAM-SHA-256\$4096:([^$]+)\$([^:]+):(.+)$/.exec(verifier);
  const authMessage = "n=user,r=rOprNGfwEbeRWgbNEkqO,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096,c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0";
  const storedKey = Buffer.from(m?.[2] ?? "", "base64");
  const serverKey = Buffer.from(m?.[3] ?? "", "base64");
  const signature = createHmac("sha256", storedKey).update(authMessage).digest();
  const clientKey = Buffer.from(Buffer.from("dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=", "base64").map((x, i) => x ^ signature[i]));
  check("l'empreinte que garde PostgreSQL pour le mot de passe de la RFC reconnait sa preuve, et en donne la signature du serveur",
    Boolean(m) && m[1] === "W22ZaJ0SNY7soEsUEjb6gQ==" && createHash("sha256").update(clientKey).digest().equals(storedKey) && createHmac("sha256", serverKey).update(authMessage).digest("base64") === "6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=", verifier);
  check("... sans contenir le mot de passe, et avec un sel neuf a chaque fois", !verifier.includes("pencil") && scramVerifier("pencil") !== scramVerifier("pencil"));
}

console.log("\n── La chaine de connexion ──");
{
  const c = parseConnection("postgresql://mon%40nom:" + ["p%", "40ss%3Aword"].join("") + "@db.exemple.fr/ma%20base?sslmode=verify-full");
  check("nom, mot de passe et base decodes", c.user === "mon@nom" && c.password === "p@ss:word" && c.database === "ma base" && c.port === 5432 && c.sslmode === "verify-full");
  check("postgres:// aussi", parseConnection("postgres://u:p@h.exemple.fr:6543/d").port === 6543);
  check("sans sslmode : require pour un hote distant", parseConnection("postgres://u:p@h.exemple.fr/d").sslmode === "require");
  check("sans sslmode : prefer pour cette machine", parseConnection("postgres://u:p@localhost/d").sslmode === "prefer");
  for (const mode of ["disable", "allow", "prefer"]) {
    const clair = note(await thrown(() => parseConnection(`postgres://u:${["se", "cret-a-ne-pa", "s-dire"].join("")}@h.exemple.fr/d?sslmode=${mode}`)));
    check(`sslmode=${mode} vers un hote distant : refuse, sans repeter la chaine (revue de la beta 3.5.0)`, clair instanceof PgError && /Refused/.test(clair.message) && !clair.message.includes("secret-a-ne-pas-dire"));
  }
  check("... mais permis sur cette machine", parseConnection("postgres://u:p@localhost/d?sslmode=disable").sslmode === "disable" && parseConnection("postgres://u:p@127.0.0.1/d?sslmode=prefer").sslmode === "prefer");
  check("no-verify reste permis vers un hote distant (chiffre, certificat non verifie, dit par la personne)", parseConnection("postgres://u:p@h.exemple.fr/d?sslmode=no-verify").sslmode === "no-verify");
  const bad = note(await thrown(() => parseConnection("postgres://u:" + ["se", "cret-a-ne-pa", "s-dire"].join("") + "@h.exemple.fr/d?sslmode=peut-etre")));
  check("un sslmode inconnu : refuse, sans repeter la chaine", bad instanceof PgError && !bad.message.includes("secret-a-ne-pas-dire"));
  const notUrl = note(await thrown(() => parseConnection("nimporte quoi secret-a-ne-pas-dire")));
  check("pas une URL : refuse, sans la repeter", notUrl instanceof PgError && !notUrl.message.includes("secret-a-ne-pas-dire"));
  check("pas une URL PostgreSQL : refuse", (await thrown(() => parseConnection("https://u:p@h.exemple.fr/d"))) instanceof PgError);
}

console.log("\n── Une session SCRAM, de bout en bout ──");
{
  const pg = await fakePg({ auth: "scram" });
  const c = await connect(pg.url());
  const r = await c.simple("SELECT 1 AS ok");
  check("SELECT 1 : une ligne, en texte, par nom de colonne", r.length === 1 && r[0].rows[0]?.ok === "1" && r[0].command === "SELECT" && r[0].rowCount === 1, JSON.stringify(r));
  check("le serveur a recu l'utilisateur, la base, l'encodage et le nom de l'application", pg.log.startups[0]?.user === pg.user && pg.log.startups[0]?.database === pg.database && pg.log.startups[0]?.client_encoding === "UTF8" && pg.log.startups[0]?.application_name === "hypervibe");
  check("les parametres de session sont lus", c.parameters.server_version === "16.4");
  check("SCRAM : le mot de passe n'a JAMAIS traverse le reseau", !pg.received().includes(Buffer.from(pg.password)));
  const p = await c.extended("SELECT $1, $2, $3, $4", [42, null, true, { a: 1 }]);
  check("une requete a parametres : les valeurs partent a part, en texte", JSON.stringify(pg.log.queries.at(-1)?.params) === JSON.stringify(["42", null, "t", '{"a":1}']) && p.rows[0]?.p1 === "42" && p.rows[0]?.p2 === null);
  check("et le texte de la requete reste tel quel (rien n'y est interpole)", pg.log.queries.at(-1)?.text === "SELECT $1, $2, $3, $4");
  const e = await thrown(() => c.simple("SELEKT 1"));
  check("une erreur du serveur : son code SQL et son message", e instanceof PgError && e.sqlstate === "42601" && /syntax error/.test(e.message));
  const after = await c.simple("SELECT 1 AS ok");
  check("et la connexion reste utilisable apres elle", after[0]?.rows[0]?.ok === "1");
  const many = await c.simple("CREATE TABLE essai (id int); INSERT INTO essai VALUES (1)");
  check("plusieurs instructions dans un message : un resultat chacune", many.length === 2 && many[0].command === "CREATE" && many[0].rowCount === null && many[1].command === "INSERT" && many[1].rowCount === 1, JSON.stringify(many));
  await c.close();
  await pg.close();
}

console.log("\n── L'executeur du contrat ──");
{
  const pg = await fakePg({ auth: "scram" });
  const ex = pgExecutor(pg.url());
  check("se connecte au premier usage, pas avant", pg.log.sessions === 0);
  const r = await ex.query("SELECT 1 AS ok");
  check("query rend {rows, rowCount, command}", r.rows[0]?.ok === "1" && r.rowCount === 1 && r.command === "SELECT" && pg.log.sessions === 1);
  const ok = await ex.batch(["CREATE TABLE essai (id int)", "INSERT INTO essai VALUES (1)"]);
  const texts = () => pg.log.queries.map((q) => q.text.trim().toUpperCase());
  check("un lot atomique : dans UNE transaction, un resultat par instruction", ok.length === 2 && texts().slice(-4).join("|") === "BEGIN|CREATE TABLE ESSAI (ID INT)|INSERT INTO ESSAI VALUES (1)|COMMIT", texts().slice(-4).join("|"));
  const before = pg.log.queries.length;
  const e = await thrown(() => ex.batch(["INSERT INTO essai VALUES (2)", "SELEKT 2", "INSERT INTO essai VALUES (3)"]));
  const sent = pg.log.queries.slice(before).map((q) => q.text.trim().toUpperCase());
  check("un echec dans un lot atomique : tout est annule, rien d'applique", e?.applied === 0 && e?.failedStatement === 2 && sent.at(-1) === "ROLLBACK" && !sent.includes("COMMIT") && !sent.includes("INSERT INTO ESSAI VALUES (3)"), sent.join("|"));
  const before2 = pg.log.queries.length;
  const e2 = await thrown(() => ex.batch(["INSERT INTO essai VALUES (4)", "SELEKT 4", "INSERT INTO essai VALUES (5)"], { atomic: false }));
  const sent2 = pg.log.queries.slice(before2).map((q) => q.text.trim().toUpperCase());
  check("non atomique : l'erreur dit ce qui a ete applique, et rien ne part apres", e2?.applied === 1 && e2?.failedStatement === 2 && !sent2.includes("BEGIN") && !sent2.includes("INSERT INTO ESSAI VALUES (5)"), sent2.join("|"));
  await ex.close();
  check("une chaine invalide est dite tout de suite, sans rien ouvrir", note(await thrown(() => pgExecutor("pas une url secret-a-ne-pas-dire"))) instanceof PgError);
  await pg.close();
}

console.log("\n── Les autres authentifications ──");
{
  for (const auth of ["md5", "cleartext", "trust"]) {
    const pg = await fakePg({ auth });
    const c = await connect(pg.url());
    const r = await c.simple("SELECT 1 AS ok");
    check(`${auth} : la session s'ouvre et repond`, r[0]?.rows[0]?.ok === "1");
    if (auth === "md5") check("md5 : le mot de passe ne traverse pas en clair", !pg.received().includes(Buffer.from(pg.password)));
    await c.close();
    await pg.close();
  }
  const pg = await fakePg({ auth: "scram" });
  const wrong = note(await thrown(() => connect(pg.url({ withPassword: "pas-le-bon-secret-a-ne-pas-dire" }))));
  check("mauvais mot de passe : refus du serveur (28P01), dit tel quel", wrong instanceof PgError && wrong.sqlstate === "28P01" && !wrong.message.includes("pas-le-bon-secret-a-ne-pas-dire"));
  const noDb = note(await thrown(() => connect(pg.url({ db: "inconnue" }))));
  check("base inconnue : dite (3D000)", noDb?.sqlstate === "3D000");
  await pg.close();
  const forged = await fakePg({ auth: "scram", forgeServerSignature: true });
  const f = note(await thrown(() => connect(forged.url())));
  check("un serveur qui ne prouve pas connaitre le mot de passe : refuse, comme s'il n'etait pas la base", f instanceof PgError && /could not prove/.test(f.message));
  await forged.close();
}

console.log("\n── TLS : ce qui est demande est tenu ──");
{
  const pg = await fakePg({ auth: "cleartext", tlsAnswer: "N" });
  const e = note(await thrown(() => connect(pg.url({ sslmode: "require" }))));
  check("TLS exige, le serveur le refuse : rien ne part, pas meme le nom d'utilisateur", e instanceof PgError && /refuses TLS/.test(e.message) && pg.log.startups.length === 0);
  const c = await connect(pg.url({ sslmode: "prefer" }));
  check("prefer : sans TLS au serveur, la session s'ouvre quand meme (ici, cette machine)", (await c.simple("SELECT 1 AS ok"))[0]?.rows[0]?.ok === "1");
  await c.close();
  await pg.close();
  const odd = await fakePg({ tlsAnswer: "?" });
  const e2 = note(await thrown(() => connect(odd.url({ sslmode: "prefer" }))));
  check("une reponse a la demande TLS qui n'est ni oui ni non : refusee", e2 instanceof PgError && /something else/.test(e2.message));
  await odd.close();
  const early = await fakePg({ tlsAnswer: "S" });
  const e3 = note(await thrown(() => connect(early.url({ sslmode: "require" }))));
  check("des donnees avant la poignee de main TLS : refusees (injection possible)", e3 instanceof PgError && /before the TLS handshake/.test(e3.message));
  await early.close();
  check(
    "le mot de passe en clair ne part que chiffre, ou vers cette machine",
    passwordMayTravel({ encrypted: true, host: "db.exemple.fr" }) && passwordMayTravel({ encrypted: false, host: "127.0.0.1" }) && passwordMayTravel({ encrypted: false, host: "localhost" }) && !passwordMayTravel({ encrypted: false, host: "db.exemple.fr" }) && !passwordMayTravel({ encrypted: false, host: "127.0.0.2" }),
  );
}

console.log("\n── Delais ──");
{
  const pg = await fakePg({ auth: "trust" });
  const c = await connect(pg.url(), { queryTimeoutMs: 300 });
  const e = note(await thrown(() => c.simple("SELECT pg_sleep(60)")));
  check("une requete sans reponse : erreur dite, au lieu d'attendre pour toujours", e instanceof PgError && /did not answer in time/.test(e.message));
  await c.close();
  await pg.close();
  const closed = note(await thrown(() => connect("postgresql://u:" + ["se", "cret-a-ne-pa", "s-dire"].join("") + "@127.0.0.1:1/d?sslmode=disable", { connectTimeoutMs: 3000 })));
  check("un serveur injoignable : dit, avec l'hote, sans la chaine", closed instanceof PgError && /could not be reached/.test(closed.message) && !closed.message.includes("secret-a-ne-pas-dire"));
}

console.log("\n── Aucun message ne porte un mot de passe ──");
check(`${said.length} messages d'erreur relus : aucun ne contient un secret`, said.length >= 8 && said.every((m) => !/secret-a-ne-pas-dire|mot-de-passe-du-faux/.test(m)), said.find((m) => /secret|mot-de-passe/.test(m)));

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) {
  console.error(`${failures} ECHEC(S)`);
  process.exit(1);
}
