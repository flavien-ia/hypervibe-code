#!/usr/bin/env node
// test-delete-former-stack.mjs - /delete-project et ce qu'une ANCIENNE pile a laissé.
//
// Un projet qui a changé de fournisseur garde dans son manifeste les entrées de son ancienne pile
// (site, base, stockage). L'inventaire ne lisait que le module de la pile actuelle : ces entrées
// sortaient « à confirmer » et rien n'y touchait (29/11/2026).
// scripts/delete-project/_former.mjs les lit avec le module de LEUR fournisseur, et l'exécution les
// détruit avec ce même module, sous les mêmes réponses sur les sauvegardes. Joué avec de faux
// modules, sans réseau.
//
//   node tests/test-delete-former-stack.mjs

import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { findFormerStack, destroyFormerStack, ownerOf, shippedModules } = await import(pathToFileURL(join(ROOT, "scripts", "delete-project", "_former.mjs")).href);
const { EXIT } = await import(pathToFileURL(join(ROOT, "scripts", "stack", "contract.mjs")).href);

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 500)})`}`);
}

// ── De faux modules : deux fournisseurs par capacité, l'un actuel, l'autre ancien ──
const destroyed = [];
const notFound = () => Object.assign(new Error("not found"), { code: EXIT.NOT_FOUND });
const hostOld = {
  meta: { provider: "ancien-hote", displayName: "Ancien hôte", manifest: { kinds: ["ancien-site"], appOf: (e) => (e.id ? { id: e.id, scope: e.orgId ?? null } : null) } },
  findApp: async ({ id }) => (id === "site-1" ? { id, name: "jardin", scope: "equipe" } : Promise.reject(notFound())),
  destroyApp: async (app, { confirm }) => (destroyed.push(["host", app.id, confirm]), { verified: true }),
};
const dbOld = {
  meta: { provider: "ancienne-base", displayName: "Ancienne base", manifest: { kinds: ["ancienne-db"], residencyOf: (e) => e.region ?? null } },
  listDatabases: async () => ({ databases: [{ id: "db-1", name: "jardin", residency: "eu" }] }),
  destroyDatabase: async (d, opts) => (destroyed.push(["db", d.id, opts.confirm, opts.backedUp]), { verified: true }),
};
const storageOld = { meta: { provider: "ancien-stock", displayName: "Ancien stockage", manifest: { kinds: ["ancien-seau"] } } };
const SHIPPED = {
  host: [{ provider: "ancien-hote", module: hostOld }, { provider: "hote-actuel", module: { meta: { provider: "hote-actuel", manifest: { kinds: [] } } } }],
  db: [{ provider: "ancienne-base", module: dbOld }, { provider: "base-actuelle", module: { meta: { provider: "base-actuelle", manifest: { kinds: [] } } } }],
  storage: [{ provider: "ancien-stock", module: storageOld }],
};
const opened = [];
const OPEN = {
  openHost: async ({ module, source }) => (opened.push(["host", module.meta.provider, source]), { module }),
  openDb: async ({ module, source }) => (opened.push(["db", module.meta.provider, source]), { module }),
  openStorage: async ({ module, source }) => (opened.push(["storage", module.meta.provider, source]), { module }),
  storageInventory: async () => ({ buckets: [{ name: "jardin-assets", residency: "eu" }], missing: [{ name: "jardin-vieux" }] }),
  storageDestroy: async (_st, b, opts) => (destroyed.push(["storage", b.name, opts.confirm, opts.backedUp]), { objectsDeleted: 3 }),
};

const ENTRIES = [
  { kind: "ancien-site", id: "site-1", name: "jardin", orgId: "equipe" },
  { kind: "host-app", name: "jardin-bis", fields: { provider: "ancien-hote", id: "site-disparu" } },
  { kind: "ancienne-db", id: "db-1", name: "jardin", region: "eu" },
  { kind: "db-database", id: "db-disparue", name: "jardin-2", fields: { provider: "ancienne-base" } },
  { kind: "ancien-seau", name: "jardin-assets" },
  { kind: "ancien-seau", name: "jardin-vieux" },
  // Une entrée de la pile ACTUELLE : jamais lue ici.
  { kind: "db-database", id: "db-actuelle", name: "jardin", fields: { provider: "base-actuelle" } },
  // Une entrée que rien ne rattache à un fournisseur : laissée telle quelle.
  { kind: "host-app", name: "sans-fournisseur" },
];

console.log("── À qui appartient une entrée ──");
check("un type propre à un module désigne ce module", JSON.stringify(ownerOf(ENTRIES[0], SHIPPED)) === '{"capability":"host","provider":"ancien-hote"}');
check("un type générique porte son fournisseur dans ses champs", JSON.stringify(ownerOf(ENTRIES[3], SHIPPED)) === '{"capability":"db","provider":"ancienne-base"}');
check("une entrée qui ne dit pas son fournisseur : rien ne le devine", ownerOf(ENTRIES[7], SHIPPED) === null);

console.log("\n── L'inventaire ──");
const found = await findFormerStack({ entries: ENTRIES, active: { host: "hote-actuel", db: "base-actuelle", storage: "stock-actuel" }, projectDir: ".", project: "jardin", open: OPEN, shipped: SHIPPED });
const item = (cap, name) => found.groups.find((g) => g.capability === cap)?.items.find((i) => i.name === name);
check("chaque capacité de l'ancienne pile est lue par le module de SON fournisseur, ouvert comme ancien", opened.length === 3 && opened.every(([, , s]) => s === "former") && opened.some(([c, p]) => c === "host" && p === "ancien-hote") && opened.some(([c, p]) => c === "db" && p === "ancienne-base"), JSON.stringify(opened));
check("le site, la base et le seau encore là sont dits présents, avec ce qu'il faut pour les détruire", item("host", "jardin")?.status === "present" && item("host", "jardin")?.scope === "equipe" && item("db", "jardin")?.status === "present" && item("db", "jardin")?.residency === "eu" && item("storage", "jardin-assets")?.status === "present", JSON.stringify(found));
check("ce qui n'y est plus est dit disparu, jamais « à confirmer »", item("host", "jardin-bis")?.status === "missing" && item("db", "jardin-2")?.status === "missing" && item("storage", "jardin-vieux")?.status === "missing", JSON.stringify(found));
check("la base de la pile actuelle n'est jamais lue ici", !found.groups.some((g) => g.items.some((i) => i.id === "db-actuelle")));
check("found : quelque chose reste à l'ancien fournisseur", found.found === true);

{
  const closed = await findFormerStack({ entries: [ENTRIES[2]], active: {}, projectDir: ".", project: "jardin", open: { ...OPEN, openDb: async () => Promise.reject(Object.assign(new Error("locked"), { code: 2 })) }, shipped: SHIPPED });
  check("un coffre fermé : le groupe dit pourquoi, l'entrée reste à confirmer, rien n'est dit présent", closed.found === false && /vault is closed/.test(closed.groups[0]?.error ?? "") && closed.groups[0].items[0].status === "unverified", JSON.stringify(closed));
}

console.log("\n── L'exécution ──");
{
  destroyed.length = 0;
  const r = await destroyFormerStack(found, { projectDir: ".", backups: { db: null, storage: null }, open: OPEN, shipped: SHIPPED });
  const failedOf = (cap) => r.results.filter((x) => x.capability === cap && x.status === "failed");
  check("sans réponse sur les sauvegardes : le site part, la base et le seau ne sont pas touchés, et la réponse manquante est dite", destroyed.length === 1 && destroyed[0][0] === "host" && /--db-backup/.test(failedOf("db")[0]?.error ?? "") && /--storage-backup/.test(failedOf("storage")[0]?.error ?? "") && r.status === "partial", JSON.stringify(r));
}
{
  destroyed.length = 0;
  const r = await destroyFormerStack(found, { projectDir: ".", backups: { db: true, storage: "refused" }, open: OPEN, shipped: SHIPPED });
  check("avec les réponses : chacun part par le module de son fournisseur, confirmé par son nom, sous la réponse donnée", r.status === "deleted" && JSON.stringify(destroyed) === JSON.stringify([["host", "site-1", "jardin"], ["db", "db-1", "jardin", true], ["storage", "jardin-assets", "jardin-assets", "refused"]]), JSON.stringify([r, destroyed]));
  check("... et ce qui avait disparu n'est jamais redemandé", !destroyed.some((d) => ["site-disparu", "db-disparue", "jardin-vieux"].includes(d[1])));
}
{
  const r = await destroyFormerStack({ found: false, groups: [] }, { projectDir: ".", open: OPEN, shipped: SHIPPED });
  check("rien d'une ancienne pile : sauté, dit", r.status === "skipped");
}

console.log("\n── Le harnais ──");
{
  const real = await shippedModules("db");
  check("les modules livrés se lisent depuis leurs dossiers, chacun avec son meta", real.length > 0 && real.every((m) => typeof m.module.meta === "object"));
  const exe = readFileSync(join(ROOT, "scripts", "delete-project", "execute-deletions.mjs"), "utf8");
  check("la catégorie former-stack est connue de l'exécution, et dans \"all\"", /"former-stack"\]/.test(exe) && /record\("former-stack", await deleteFormerStack\(\)\)/.test(exe));
  const disc = readFileSync(join(ROOT, "scripts", "delete-project", "discover-resources.mjs"), "utf8");
  check("le bug voisin : une base déclarée absente d'une liste lue est dite disparue (plus de lecture sur une base indéfinie)", disc.includes("} else if (!dbScan.error) {") && disc.includes("// The list was read and does not hold it: gone") && /formerStack,\n\};/.test(disc));
}

console.log(`\n${checks - failures}/${checks} vérifications`);
if (failures) process.exit(1);
