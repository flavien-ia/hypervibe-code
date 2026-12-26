#!/usr/bin/env node
// test-delete-db.mjs - /delete-project and a project's database (scripts/delete-project/_db.mjs):
// what is asked of the database's module, and what its answer becomes in the report.
//
// Two things a deletion must never lose on the way:
//   - WHERE the database lives. A provider with several regions is asked there: at a default
//     region, a database of another one is not found, and the copies its backup made are looked
//     for in the wrong place;
//   - the copies a backup made that are kept APART from the database (files in a storage space).
//     Since 21/11/2026 (decision of the author) they are shown in the inventory and destroyed with it,
//     then the project's scope at the provider once empty; one that resists is said, never counted
//     as gone. A deletion that says "everything is gone" while files remain, and are billed, lies.
//   - the bucket of the weekly exports (decision 19 of the pass before lot 9): copies of the
//     database, destroyed with it under its backup answer, each bucket said, one that resists
//     never counted as gone.
//
// In memory: no network, no vault, no account.
//
//   node tests/test-delete-db.mjs

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { dbFolderOf, destroyedEntry, providerChanged, toDestroy } = await import(pathToFileURL(join(ROOT, "scripts", "delete-project", "_db.mjs")).href);

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 400)})`}`);
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

console.log("── La base qu'on demande a son module de detruire ──");
{
  const found = { id: "db-1", name: "vitrine", region: "nl-ams", createdAt: "2026-09-01T00:00:00Z" };
  check("celle de l'inventaire, avec l'endroit ou elle vit : jamais une region par defaut", same(toDestroy(found), { id: "db-1", name: "vitrine", residency: "nl-ams" }), JSON.stringify(toDestroy(found)));
  check("un inventaire qui ne dit pas ou elle vit n'invente rien : le module repondra pour lui-meme", same(toDestroy({ id: "db-2", name: "blog", region: null }), { id: "db-2", name: "blog" }) && same(toDestroy({ id: "db-3", name: "x" }), { id: "db-3", name: "x" }));
  check("rien d'autre de l'inventaire ne part vers le module", !("createdAt" in toDestroy(found)) && !("region" in toDestroy(found)));
}

console.log("\n── Ce que le rapport garde d'une base detruite ──");
{
  const p = { id: "db-1", name: "vitrine", region: "fr-par" };
  check("une base dont les copies vivaient en elle : supprimee, avec le compte de ce qui est parti", same(destroyedEntry(p, { destroyed: true, copiesDestroyed: 4 }), { id: "db-1", name: "vitrine", status: "deleted", copiesDestroyed: 4 }));
  const kept = destroyedEntry(p, { destroyed: true, copiesDestroyed: 0, backupsDestroyed: "the provider's own, with the database", backups: { bucket: "hv-backups-vitrine-0a1b2c3d", kept: true }, left: [] });
  check("une base dont les copies sont des fichiers gardes a part : le rapport dit OU elles sont, et qu'elles restent", same(kept.backups, { bucket: "hv-backups-vitrine-0a1b2c3d", kept: true }) && kept.status === "deleted" && kept.left === undefined, JSON.stringify(kept));
  const left = destroyedEntry(p, { destroyed: true, copiesDestroyed: 0, left: ["the policy hypervibe-vitrine-db (the provider failed)"] });
  check("ce que le module devait retirer avec elle et n'a pas pu est dit, jamais avale", same(left.left, ["the policy hypervibe-vitrine-db (the provider failed)"]) && left.backups === undefined, JSON.stringify(left));
  check("une reponse qui ne nomme aucun endroit ne fait inventer aucune copie gardee", destroyedEntry(p, { destroyed: true, copiesDestroyed: 0, backups: { kept: true } }).backups === undefined && destroyedEntry(p, {}).backups === undefined && destroyedEntry(p, null).status === "deleted");
}

console.log("\n── Revue finale 2.6 : la base s'ouvre dans le dossier du projet, chez le fournisseur de l'inventaire ──");
{
  const inv = { localDir: { exists: true, path: "C:/projets/vitrine" }, db: { found: true, provider: "supabase" } };
  check("le dossier de l'inventaire, jamais celui ou la commande tourne", dbFolderOf(inv, "C:/ailleurs") === "C:/projets/vitrine" && dbFolderOf({ localDir: { exists: false } }, "C:/ailleurs") === "C:/ailleurs");
  check("un autre fournisseur resolu depuis l'inventaire : refus, rien de detruit, l'inventaire a refaire", /nothing was destroyed/.test(providerChanged(inv.db, "neon") ?? "") && providerChanged(inv.db, "supabase") === null && providerChanged({ found: true }, "neon") === null);
  const execute = readFileSync(join(ROOT, "scripts", "delete-project", "execute-deletions.mjs"), "utf8");
  check("execute-deletions.mjs ouvre la base par dbFolderOf et refuse avant de detruire quand le fournisseur a change", /openDb\(\{ projectDir: dbFolderOf\(inventory, process\.cwd\(\)\) \}\)/.test(execute) && /const changed = providerChanged\(section, db\.provider\);\n\s*if \(changed\) return \{ status: "failed", error: changed \};/.test(execute.replace(/\r\n/g, "\n")) && !/openDb\(\{ projectDir: process\.cwd\(\) \}\)/.test(execute));
}

console.log("\n── Le script de suppression s'en sert, et la skill le dit ──");
{
  const execute = readFileSync(join(ROOT, "scripts", "delete-project", "execute-deletions.mjs"), "utf8");
  check("execute-deletions.mjs demande la destruction par toDestroy, et range la reponse par destroyedEntry", /destroyDatabase\(toDestroy\(p\), \{ confirm: p\.name/.test(execute) && /results\.push\(destroyedEntry\(p, r\)\)/.test(execute) && !/destroyDatabase\(\{ id: p\.id, name: p\.name \}/.test(execute));
  const skill = readFileSync(join(ROOT, "skills", "delete-project", "SKILL.md"), "utf8");
  // Decision of 21/11/2026: the copies kept apart go with the database, shown before the person decides.
  check("la skill montre ces copies dans l'inventaire avant la question, et dit qu'elles partent avec la base, le Project ensuite", /`db\.projects\[\]\.backups`/.test(skill) && /the backups made by the shared clock/.test(skill) && /`backups\.destroyed`/.test(skill) && /`scopeRemoved`/.test(skill) && !/Never offer to delete them/.test(skill) && !/were \*\*not\*\* deleted/.test(skill));
  check("... et l'avertissement de depart ne dit plus qu'elles restent", !/where the backups\s+are files kept apart, they stay/.test(skill));
  const clockSide = readFileSync(join(ROOT, "scripts", "delete-project", "_clock.mjs"), "utf8");
  check("le rappel de la cle d'une sauvegarde part avec la sauvegarde", /"db-backup-key": "db-backup"/.test(clockSide) && /Object\.values\(REMINDER_FOLLOWS\)\.some\(\(category\) => scopeSet\.has\(category\)\)/.test(execute));
}

console.log("\n── Decision 19 : le bucket des exports de la semaine part avec la base ──");
{
  const { destroyExports } = await import(pathToFileURL(join(ROOT, "scripts", "delete-project", "_db.mjs")).href);
  const asked = [];
  const destroy = async (bucket, opts) => {
    asked.push({ bucket, opts });
    if (bucket.name === "atelier-exports-2") throw Object.assign(new Error("3 objects could not be deleted"), { objectsDeleted: 5 });
    return { objectsDeleted: 16 };
  };
  const key = { vaultItem: "STORAGE_EXPORT_ATELIER", byHand: "https://console.example/keys", procedure: "scripts/storage/providers/x/SETUP.md#export-key" };
  const lines = typeof destroyExports === "function" ? await destroyExports(destroy, [{ name: "atelier-exports", residency: "eu", key, objectCount: 16 }, { name: "atelier-exports-2", residency: "fr-par" }], true) : [];
  check("chaque bucket demande a la facade du stockage, avec sa residence et son nom exact repete, sous la reponse de la base", same(asked.map((a) => [a.bucket.name, a.bucket.residency, a.opts.confirm, a.opts.backedUp]), [["atelier-exports", "eu", "atelier-exports", true], ["atelier-exports-2", "fr-par", "atelier-exports-2", true]]), JSON.stringify(asked));
  check("... detruit : dit, avec ce qui est parti, et la cle faite a la main garde sa page (a retirer a la main)", lines[0]?.status === "deleted" && lines[0]?.objectsDeleted === 16 && same(lines[0]?.key, key), JSON.stringify(lines[0]));
  check("... un bucket qui resiste : un echec dit, jamais compte comme parti", lines[1]?.status === "failed" && /could not be deleted/.test(lines[1]?.error ?? "") && lines[1]?.objectsDeleted === 5 && !("key" in (lines[1] ?? {})), JSON.stringify(lines[1]));
  const refused = [];
  const none = typeof destroyExports === "function" ? [await destroyExports(destroy, [], true), await destroyExports(destroy, undefined, true)] : null;
  if (typeof destroyExports === "function") await destroyExports(async (b, o) => { refused.push(o.backedUp); return { objectsDeleted: 0 }; }, [{ name: "x-exports", residency: null }], "refused");
  check("... un refus de sauvegarde dit par la personne passe tel quel, et sans bucket aucune ligne", same(refused, ["refused"]) && same(none, [[], []]));
  const execute = readFileSync(join(ROOT, "scripts", "delete-project", "execute-deletions.mjs"), "utf8");
  check("execute-deletions.mjs : par la facade du stockage, sous --db-backup, et seulement quand toute la base est partie (decision 19)", /destroyExports\(\(bucket, opts\) => storageFacade\.destroy\(st, bucket, opts\), listed, DB_BACKUP === "yes" \? true : "refused"\)/.test(execute) && /exportsAfterTheDatabase\(scopeSet\.has\("repository"\), report\.deleted\.db\?\.status === "deleted"\)/.test(execute) && /if \(listed\.length && !dbWhole\) buckets = kept\(/.test(execute));
}

console.log("\n── Decision du 21/11/2026 : les copies gardees a part partent avec la base, puis le Project ──");
{
  const mod = await import(pathToFileURL(join(ROOT, "scripts", "delete-project", "_db.mjs")).href);
  const p = { id: "db-1", name: "vitrine", region: "fr-par" };
  check("ce qu'on demande au module : avec ses sauvegardes", same(mod.DESTROY_OPTIONS, { withBackups: true }));
  const gone = destroyedEntry(p, { destroyed: true, copiesDestroyed: 0, backups: { bucket: "hv-backups-vitrine-0a1b2c3d", destroyed: true, objectsDeleted: 5 }, scopeRemoved: "hypervibe-vitrine", left: [] });
  check("le rapport dit les copies supprimees avec leur nombre, et le Project retire", same(gone.backups, { bucket: "hv-backups-vitrine-0a1b2c3d", destroyed: true, objectsDeleted: 5 }) && gone.scopeRemoved === "hypervibe-vitrine" && gone.left === undefined, JSON.stringify(gone));
  const resisted = destroyedEntry(p, { destroyed: true, backups: { bucket: "hv-backups-vitrine-0a1b2c3d", kept: true, error: "1 copy could not be deleted" }, left: ["the backups' bucket hv-backups-vitrine-0a1b2c3d (1 copy could not be deleted): empty it and delete it in the console"] });
  check("... un bucket qui resiste : garde, avec pourquoi, et dans left (le geste a la main) ; aucun Project dit retire", resisted.backups?.kept === true && /could not be deleted/.test(resisted.backups.error) && resisted.left?.length === 1 && resisted.scopeRemoved === undefined, JSON.stringify(resisted));

  // The inventory: where the copies are and how much, by the module's listBackups.
  const asked = [];
  const listing = { listBackups: async (d) => (asked.push(d), { place: { bucket: "hv-backups-vitrine-0a1b2c3d", residency: "fr-par" }, copies: [{ name: "a", size: 1000 }, { name: "b", size: 2500 }] }) };
  const seen = await mod.backupsOf(listing, p);
  check("l'inventaire : le bucket, sa residence, le nombre de copies et leur volume, demandes la ou vit la base", same(seen, { backups: { bucket: "hv-backups-vitrine-0a1b2c3d", residency: "fr-par", objectCount: 2, sizeBytes: 3500 } }) && same(asked, [{ id: "db-1", name: "vitrine", residency: "fr-par", project: "vitrine" }]), JSON.stringify({ seen, asked }));
  check("... aucune copie gardee a part (place nulle), un module sans le verbe, ou qui ne le prend pas en charge (6), ou sans Project (4) : rien", same(await mod.backupsOf({ listBackups: async () => ({ place: null, copies: [] }) }, p), {}) && same(await mod.backupsOf({}, p), {}) && same(await mod.backupsOf({ listBackups: async () => { throw Object.assign(new Error("unsupported"), { code: 6 }); } }, p), {}) && same(await mod.backupsOf({ listBackups: async () => { throw Object.assign(new Error("no project"), { code: 4 }); } }, p), {}));
  const failed = await mod.backupsOf({ listBackups: async () => { throw Object.assign(new Error("403 AccessDenied"), { code: 1 }); } }, p);
  check("... une lecture qui echoue est dite, jamais prise pour « aucune copie »", /403/.test(failed.backupsError ?? "") && !("backups" in failed), JSON.stringify(failed));

  // The site's line no longer says the Project stays once the database's module removed it.
  const report = { deleted: { host: { results: [{ id: "s", remains: [{ what: "the Scaleway Project \"hypervibe-vitrine\"", scope: "hypervibe-vitrine" }, { what: "autre chose" }] }] }, db: { results: [{ id: "db-1", scopeRemoved: "hypervibe-vitrine" }] } } };
  mod.settleRemains(report);
  check("le Project retire n'est plus dit « reste » sur la ligne du site ; le reste de ce que le site laisse est garde", same(report.deleted.host.results[0].remains, [{ what: "autre chose" }]), JSON.stringify(report.deleted.host));
  const keptReport = { deleted: { host: { results: [{ id: "s", remains: [{ what: "x", scope: "hypervibe-vitrine" }] }] }, db: { results: [{ id: "db-1" }] } } };
  mod.settleRemains(keptReport);
  check("... un Project qui n'a pas ete retire reste dit", keptReport.deleted.host.results[0].remains?.length === 1);
  const alone = { deleted: { host: { results: [{ id: "s", remains: [{ what: "x", scope: "hypervibe-vitrine" }] }] }, db: { results: [{ scopeRemoved: "hypervibe-vitrine" }] } } };
  mod.settleRemains(alone);
  check("... une ligne du site qui ne laissait que lui ne porte plus de remains", !("remains" in alone.deleted.host.results[0]));

  const execute = readFileSync(join(ROOT, "scripts", "delete-project", "execute-deletions.mjs"), "utf8");
  check("execute-deletions.mjs demande la destruction avec ses sauvegardes, et corrige la ligne du site apres la base", /backedUp: DB_BACKUP === "yes" \? true : "refused", \.\.\.DESTROY_OPTIONS \}/.test(execute) && /record\("db", r\);[\s\S]{0,200}settleRemains\(report\);/.test(execute));
  const discover = readFileSync(join(ROOT, "scripts", "delete-project", "discover-resources.mjs"), "utf8");
  check("discover-resources.mjs lit les copies de chaque base de l'inventaire par backupsOf", /for \(const p of projects\) Object\.assign\(p, await backupsOf\(db\.module, p\)\);/.test(discover));
}

console.log("\n── Decision du 08/12/2026 : sans base, l'enveloppe vide du projet chez l'hebergeur est retiree par son module ──");
{
  // Banc du 07/12/2026 : un projet SANS base supprime, son Project restait, vide, et la personne
  // etait renvoyee a la console. Le verbe de l'hebergeur (removeEmptyScope) est passe en parametre :
  // ce que devient le rapport se prouve sans hebergeur.
  const mod = await import(pathToFileURL(join(ROOT, "scripts", "delete-project", "_db.mjs")).href);
  const settle = typeof mod.removeEmptyScopes === "function" ? mod.removeEmptyScopes : async (report) => report;
  const envelope = () => ({ what: "the provider's envelope \"hypervibe-vitrine\"", why: "the envelope the site lived in.", cost: "nothing", remove: "the provider's console", scope: "hypervibe-vitrine" });
  const reportOf = (...sites) => ({ deleted: { host: { status: "deleted", results: sites } } });

  // Retiree : l'entree quitte remains, la ligne du site le dit.
  const asked = [];
  const said = [];
  const done = reportOf({ id: "s", name: "vitrine", status: "deleted", remains: [envelope(), { what: "autre chose" }] });
  await settle(done, async (o, wait) => (asked.push([o, wait]), { removed: true, waitedSeconds: 7 }), { say: (name) => said.push(name) });
  const doneSite = done.deleted.host.results[0];
  check("retiree : le verbe recoit le nom exact de l'enveloppe et rien d'autre (ses delais par defaut), prevenu avant l'attente", same(asked, [[{ scope: "hypervibe-vitrine" }, undefined]]) && same(said, ["hypervibe-vitrine"]), JSON.stringify({ asked, said }));
  check("... l'entree quitte remains, le reste de ce que le site laisse est garde, et la ligne du site dit scopeRemoved avec l'attente", same(doneSite.remains, [{ what: "autre chose" }]) && doneSite.scopeRemoved === "hypervibe-vitrine" && doneSite.scopeWaitedSeconds === 7, JSON.stringify(doneSite));
  const alone = reportOf({ id: "s", remains: [envelope()] });
  await settle(alone, async () => ({ removed: true, waitedSeconds: 0 }));
  check("... une ligne qui ne laissait qu'elle ne porte plus de remains, et aucune attente n'est dite quand il n'y en a pas eu", !("remains" in alone.deleted.host.results[0]) && alone.deleted.host.results[0].scopeRemoved === "hypervibe-vitrine" && !("scopeWaitedSeconds" in alone.deleted.host.results[0]), JSON.stringify(alone.deleted.host.results[0]));
  const absent = reportOf({ id: "s", remains: [envelope()] });
  await settle(absent, async () => ({ removed: true, absent: true }));
  check("... deja partie (absent) : elle n'est plus dite « reste », et rien n'est dit retire par cette suppression", !("remains" in absent.deleted.host.results[0]) && !("scopeRemoved" in absent.deleted.host.results[0]), JSON.stringify(absent.deleted.host.results[0]));

  // Ratee : l'entree reste, avec ce qui a ete tente et pourquoi.
  const held = reportOf({ id: "s", remains: [envelope()] });
  await settle(held, async () => ({ removed: false, holdsOther: true, why: "it holds something else (the project's files)" }));
  const heldEntry = held.deleted.host.results[0].remains?.[0];
  check("ratee, elle porte autre chose : l'entree reste, son why complete par la tentative et sa raison, holdsOther garde, rien dit retire", heldEntry?.scope === "hypervibe-vitrine" && /^the envelope the site lived in\. The deletion tried to remove it itself and could not: it holds something else \(the project's files\)\.$/.test(heldEntry?.why ?? "") && heldEntry.holdsOther === true && heldEntry.remove === "the provider's console" && !("scopeRemoved" in held.deleted.host.results[0]), JSON.stringify(held.deleted.host.results[0]));
  const slow = reportOf({ id: "s", remains: [envelope()] });
  await settle(slow, async () => ({ removed: false, why: "the host was still emptying it after 5 minutes" }));
  check("... encore tenue apres l'attente : dite avec sa raison, sans holdsOther", /could not: the host was still emptying it after 5 minutes\.$/.test(slow.deleted.host.results[0].remains?.[0]?.why ?? "") && !("holdsOther" in slow.deleted.host.results[0].remains[0]), JSON.stringify(slow.deleted.host.results[0]));
  const thrown = reportOf({ id: "s", remains: [envelope()] });
  const survived = await settle(thrown, async () => { throw new Error("the host could not be reached"); }).then(() => true, () => false);
  check("... un verbe qui leve n'arrete pas la suppression : l'entree reste, l'erreur dite", survived && /could not: the host could not be reached\.$/.test(thrown.deleted.host.results[0].remains?.[0]?.why ?? ""), JSON.stringify(thrown.deleted.host.results[0]));

  // Verbe absent (un hebergeur sans enveloppe) : le rapport ne bouge pas.
  const without = reportOf({ id: "s", remains: [envelope()] });
  const before = JSON.stringify(without);
  await settle(without, undefined, { say: () => said.push("jamais") });
  check("verbe absent : le rapport reste tel quel, rien n'est annonce", JSON.stringify(without) === before && !said.includes("jamais") && typeof mod.removeEmptyScopes === "function");

  // Aucune entree avec scope : le verbe n'est pas appele.
  let calls = 0;
  const none = reportOf({ id: "a", remains: [{ what: "autre chose" }] }, { id: "b", status: "deleted" }, { id: "c", status: "failed", error: "x" });
  const noneBefore = JSON.stringify(none);
  await settle(none, async () => ((calls += 1), { removed: true }));
  await settle({ deleted: {} }, async () => ((calls += 1), { removed: true }));
  await settle({ deleted: { host: { status: "deleted", results: [{ id: "d", remains: [envelope()] }] }, db: {} } }, async () => ((calls += 1), { removed: true }));
  check("aucune entree avec scope, ou aucun site supprime : le verbe n'est pas appele et le rapport ne bouge pas", calls === 1 && JSON.stringify(none) === noneBefore, `${calls} ${JSON.stringify(none)}`);

  // Deux sites du meme projet dans la meme enveloppe : demandee une fois, dite sur chaque ligne.
  let twice = 0;
  const two = reportOf({ id: "a", remains: [envelope()] }, { id: "b", remains: [envelope()] });
  await settle(two, async () => ((twice += 1), { removed: true, waitedSeconds: 3 }));
  check("deux sites dans la meme enveloppe : demandee une seule fois, retiree des deux lignes", twice === 1 && two.deleted.host.results.every((s) => !("remains" in s) && s.scopeRemoved === "hypervibe-vitrine"), `${twice} ${JSON.stringify(two.deleted.host.results)}`);

  const execute = readFileSync(join(ROOT, "scripts", "delete-project", "execute-deletions.mjs"), "utf8").replace(/\r\n/g, "\n");
  const at = (re) => execute.search(re);
  const settleAt = at(/\nawait removeEmptyScopes\(report, hostModule\?\.removeEmptyScope, \{\n  say: \(name\) => process\.stderr\.write\(`\[delete-project\] Waiting for the host /);
  check("execute-deletions.mjs le demande au module de l'hebergeur hors du bloc de la base (donc aussi sans base), et previent sur la sortie d'erreur avant l'attente", settleAt > 0 && /\n  hostModule = st\.module;\n/.test(execute));
  check("... en dernier : apres la base, l'ancienne pile, le depot et le bucket des exports, qui peuvent vivre dans la meme enveloppe ; avant le rapport", settleAt > at(/\n  settleRemains\(report\);\n\}\n/) && settleAt > at(/record\("former-stack", /) && settleAt > at(/record\("repository", /) && settleAt > at(/\n  report\.exports = await exportsAfterTheDatabase\(/) && settleAt < at(/\nconsole\.log\(JSON\.stringify\(report, null, 2\)\);/));
  const skill = readFileSync(join(ROOT, "skills", "delete-project", "SKILL.md"), "utf8");
  check("la skill dit que l'execution attend puis retire l'enveloppe elle-meme (scopeRemoved sur la ligne du site), et que sinon l'entree remains le dit", /`scopeRemoved` on the site's own line/.test(skill) && /`holdsOther: true`/.test(skill) && /\[delete-project\] Waiting for the host/.test(skill));
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) {
  console.error(`${failures} ECHEC(S)`);
  process.exitCode = 1;
}
