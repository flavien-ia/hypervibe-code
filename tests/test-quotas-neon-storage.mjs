#!/usr/bin/env node
// test-quotas-neon-storage.mjs - /quotas reads a Neon database's size where Neon computes the free
// plan's cap (the corrective 3.4.16 / 2.4.15, reported into the seam in the pass before lot 9, R5c).
//
// On 22/10/2026 312 MB of a Launch account shown as 0 GB, and on 16/10/2026 the 17
// projects of a free account all read 0 behind a green 0 %: the project's figure
// (synthetic_storage_size) is a legacy counter. The size is the sum of the logical_size of a
// database's branches (Neon's usage calculations, read on 23/10/2026), read for every database
// (the project's figure only when the branches do not answer, and said); a size read nowhere is
// never a 0; and when no size could be read, or every database weighs 0 while some of them compute
// or send data, the storage is "unavailable", with why, never a green 0 %. The free plan caps 1 GB
// per project and 20 GB in total (read on 23/10/2026, 0.5 GB per project before), in ONE place,
// plan.js, which the clock's job reads too.
//
// In process: the database module in front of a stand-in Neon (fixtures/fake-neon.mjs), then the
// database part of the report (fetchDatabase of quotas-fetch.mjs, the administrator's or the
// person's). No account, no network, no vault.
//
//   node tests/test-quotas-neon-storage.mjs

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fakeNeon } from "./fixtures/fake-neon.mjs";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts");
const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const neonModule = await load("db/providers/neon/index.mjs");
const { PLAN } = await load("db/providers/neon/plan.js");
const facade = await load("db/db.mjs");
const report = join(SCRIPTS, "quotas-fetch.mjs");

let checks = 0;
let failures = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? `   (${String(detail).slice(0, 500)})` : ""}`);
}

const MB = 1024 * 1024;
const GB = 1073741824;
const dir = mkdtempSync(join(tmpdir(), "hv-quotas-neon-"));
const open = (neon) => facade.openDb({ projectDir: dir, module: neonModule, credential: () => ({ apiKey: "cle de recette neon" }), fetchImpl: neon.fetch });
const metric = (line, start) => line.metrics.find((m) => m.name.startsWith(start));

try {
  console.log("── Les plafonds du plan gratuit, relus le 23/10/2026, en un seul endroit ──");
  check("1 Go par projet et 20 Go en tout, relus le 23/10/2026 (0,5 Go par projet avant)", PLAN.perDatabase.storageGB === 1 && PLAN.perAccount.storageGB === 20 && PLAN.checkedOn === "2026-10-23");
  check("limits() du module rend ceux-là, le plafond du compte compris", neonModule.limits().perAccount.storageGB === 20 && neonModule.limits().perDatabase.storageGB === 1);

  if (!existsSync(report)) {
    console.log("     (pas de /quotas dans ce harnais : le rapport n'est pas joué)");
  } else {
    const q = await load("quotas-fetch.mjs");

    console.log("\n── Un compte Launch : le projet dit 0, ses branches disent la taille ──");
    {
      const neon = fakeNeon({ organisations: [{ id: "org-l", name: "Launch", plan: "launch" }] });
      const boutique = neon.addProject("boutique", { orgId: "org-l", syntheticSize: 0, logicalSize: 312 * MB });
      boutique.branches.push({ id: "br-dev", name: "dev", default: false, created_at: "2026-10-01T00:00:00Z", logical_size: 40 * MB });
      const muet = neon.addProject("muet", { orgId: "org-l", syntheticSize: 0 });
      neon.fail = { [`GET /projects/${muet.id}/branches`]: 500 };
      const db = await open(neon);
      const r = await db.module.quotas();
      const b = r.databases.find((d) => d.name === "boutique");
      const m = r.databases.find((d) => d.name === "muet");
      check("la taille d'une base est la somme de ses branches (312 + 40 Mo), lue là, jamais 0", Math.abs(b.storageGB - (352 * MB) / GB) < 1e-9 && b.storageFrom === "branches", JSON.stringify(b));
      check("une base dont les branches ne répondent pas et dont le projet dit 0 : taille illisible (null), jamais 0", m.storageGB === null && m.storageFrom === "unread", JSON.stringify(m));
      const line = await q.fetchDatabase({ value: db });
      check("le rapport montre la plus grosse base lue, sans plafond sur un plan payant", /boutique/.test(metric(line, "Storage projet")?.name ?? "") && Math.abs(metric(line, "Storage projet").used - 0.344) < 0.001 && metric(line, "Storage projet").limit === null, JSON.stringify(line.metrics));
      check("... dit la base illisible, laissée de côté, et à vérifier dans la console", /Taille illisible pour 1 base\(s\) \(muet\)/.test(line.note) && /console de Neon/.test(line.note), line.note);
      check("... et le détail la marque illisible, sans chiffre", line.breakdown?.find((x) => x.label === "muet")?.storageUnread === true && line.breakdown.find((x) => x.label === "muet").storageGB === null, JSON.stringify(line.breakdown));
      check("le coût du mois d'un plan payant n'est pas estimé, et c'est dit", line.cost?.status === "not-estimated" && /Billing/.test(line.cost.note), JSON.stringify(line.cost));
    }

    console.log("\n── Un compte gratuit : les branches comptent, aux plafonds d'aujourd'hui ──");
    {
      const neon = fakeNeon({ organisations: [{ id: "org-f", name: "Gratuite", plan: "free" }] });
      neon.addProject("vitrine", { orgId: "org-f", syntheticSize: 12 * MB, logicalSize: 1200 * MB });
      neon.addProject("blog", { orgId: "org-f", syntheticSize: 12 * MB, logicalSize: 30 * MB });
      const db = await open(neon);
      const line = await q.fetchDatabase({ value: db });
      const heaviest = metric(line, "Storage projet");
      check("la taille se lit sur les branches même quand le projet dit autre chose (1,2 Go, pas 12 Mo)", /vitrine/.test(heaviest?.name ?? "") && Math.abs(heaviest.used - 1.172) < 0.001 && heaviest.limit === 1, JSON.stringify(heaviest));
      check("... au-delà de 1 Go par projet, le dépassement est dit", /storage > 1 GB sur 1 projet\(s\) : vitrine/.test(line.note), line.note);
      const total = metric(line, "Storage total");
      check("le plafond de 20 Go pour toutes les bases ensemble est une ligne du rapport", total?.limit === 20 && Math.abs(total.used - 1.201) < 0.001 && total.scope === "account", JSON.stringify(total));
      check("le coût du mois du plan gratuit : 0 $", line.cost?.status === "free" && line.cost.projected === 0 && line.cost.currency === "USD", JSON.stringify(line.cost));
    }

    console.log("\n── Des branches muettes : le chiffre du projet, et c'est dit ──");
    {
      const neon = fakeNeon({ organisations: [{ id: "org-f", name: "Gratuite", plan: "free" }] });
      const p = neon.addProject("vitrine", { orgId: "org-f", syntheticSize: 80 * MB });
      neon.fail = { [`GET /projects/${p.id}/branches`]: 503 };
      const db = await open(neon);
      const line = await q.fetchDatabase({ value: db });
      check("le chiffre du projet en dernier recours, quand les branches ne répondent pas", Math.abs(metric(line, "Storage projet")?.used - 0.078) < 0.001, JSON.stringify(line.metrics));
      check("... et la note le dit", /lue sur le compteur de la base/.test(line.note), line.note);
    }

    console.log("\n── Le compte du 16/10/2026 : rien de lisible, du calcul compté ──");
    {
      const neon = fakeNeon({ organisations: [{ id: "org-f", name: "Gratuite", plan: "free" }] });
      const fails = {};
      for (const name of ["un", "deux", "trois"]) {
        const p = neon.addProject(name, { orgId: "org-f", syntheticSize: 0 });
        fails[`GET /projects/${p.id}/branches`] = 500;
      }
      neon.fail = fails;
      const db = await open(neon);
      const line = await q.fetchDatabase({ value: db });
      const s = metric(line, "Storage projet");
      check("jamais un 0 % vert : le stockage est « indisponible », sans chiffre ni pourcentage", s && s.used === null && s.pctUsed === null && typeof s.unavailable === "string" && /aucune base/.test(s.unavailable), JSON.stringify(s));
      check("... pas de ligne du total sur des tailles que personne n'a lues", !metric(line, "Storage total"));
      check("... la note le dit", /Stockage indisponible/.test(line.note), line.note);
    }

    console.log("\n── Des branches à 0 alors que du trafic sort ──");
    {
      const neon = fakeNeon({ organisations: [{ id: "org-f", name: "Gratuite", plan: "free" }] });
      neon.addProject("vide", { orgId: "org-f", syntheticSize: 0, logicalSize: 0 });
      neon.addProject("aussi", { orgId: "org-f", syntheticSize: 0, logicalSize: 0 });
      const db = await open(neon);
      const line = await q.fetchDatabase({ value: db });
      const s = metric(line, "Storage projet");
      check("0 octet partout avec du calcul et du trafic : indisponible, avec sa raison", s?.used === null && /0 octet pour chaque base/.test(s?.unavailable ?? ""), JSON.stringify(s));
      check("... et le détail ne donne aucun chiffre de taille", line.breakdown?.every((x) => x.storageGB === null && x.storageUnread === true), JSON.stringify(line.breakdown));
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) {
  console.error(`${failures} ECHEC(S)`);
  process.exit(1);
}
