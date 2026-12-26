#!/usr/bin/env node
// test-quotas-buckets-cost.mjs - /quotas: the size of each bucket, and the month's cost (the
// corrective 3.4.16 / 2.4.15, hypervibe-learn's improvements imp-20261023-04 and -06, reported into
// the seam in the pass before lot 9, R5c).
//   - The storage's sum said that it was filling up, never which bucket: the storage module gives
//     each bucket its size and its number of objects, the largest first, a bucket not measured yet
//     without a size (never 0), one measured but no longer listed without a residency.
//   - The month's cost, only what is sure: the host's own billing on a paid plan (the usage
//     projected at its pace, the plan counted once), free on its free plan without a call, and
//     "unavailable" when the billing cannot be read (never $0); the storage beyond its free tier at
//     its published price; the database's free plan at $0, a paid one not estimated. The report
//     gathers them, adds only what is known, says whether that is complete, and names what is not
//     counted. Nothing reads the billing of the clock's or the storage's provider.
//
// In process: each module in front of its stand-in (fake-cloudflare, fake-vercel, fake-neon), then
// the report's functions (fetchStorage, fetchHost, fetchDatabase, gatherCost of quotas-fetch.mjs).
// No account, no network, no vault.
//
//   node tests/test-quotas-buckets-cost.mjs

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fakeCloudflare } from "./fixtures/fake-cloudflare.mjs";
import { fakeNeon } from "./fixtures/fake-neon.mjs";
import { fakeVercel } from "./fixtures/fake-vercel.mjs";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts");
const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const report = join(SCRIPTS, "quotas-fetch.mjs");

let checks = 0;
let failures = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? `   (${String(detail).slice(0, 500)})` : ""}`);
}

const GIB = 2 ** 30;
const dir = mkdtempSync(join(tmpdir(), "hv-quotas-cost-"));

try {
  if (!existsSync(report)) {
    console.log("(pas de /quotas dans ce harnais : rien à jouer)");
  } else {
    const q = await load("quotas-fetch.mjs");
    const storage = await load("storage/storage.mjs");
    const vercel = await load("host/providers/vercel/index.mjs");
    const neonModule = await load("db/providers/neon/index.mjs");
    const dbFacade = await load("db/db.mjs");
    const TOKEN = "jeton de recette du stockage";

    console.log("── La taille de chaque compartiment, le plus gros d'abord ──");
    {
      const cf = fakeCloudflare({ token: TOKEN });
      cf.seed("site-medias", "eu");
      cf.seed("site-exports", "global");
      cf.seed("tout-neuf", "global");
      const now = new Date();
      const at = (h) => new Date(now.getTime() - h * 3600 * 1000).toISOString();
      cf.storageSamples.push(
        { max: { payloadSize: 9 * GIB, metadataSize: 0, objectCount: 900 }, dimensions: { bucketName: "site-medias", datetime: at(0.5) } },
        { max: { payloadSize: 2 * GIB, metadataSize: 0, objectCount: 12 }, dimensions: { bucketName: "site-exports", datetime: at(0.5) } },
        { max: { payloadSize: 1 * GIB, metadataSize: 0, objectCount: 3 }, dimensions: { bucketName: "parti-hier", datetime: at(1) } },
      );
      const st = await storage.openStorage({ projectDir: dir, credential: () => TOKEN, fetchImpl: cf.fetch });
      const line = await q.fetchStorage({ value: st });
      const rows = line.breakdown ?? [];
      check("chaque compartiment avec sa taille et son nombre d'objets, le plus gros d'abord", rows[0]?.bucket === "site-medias" && rows[0].storageGB === 9 && rows[0].objects === 900 && rows[1]?.bucket === "site-exports" && rows[1].storageGB === 2 && rows[1].objects === 12, JSON.stringify(rows));
      check("... sa résidence dite (UE)", rows[0]?.residency === "eu" && /\(EU\)/.test(rows[0].label) && rows[1]?.residency === "global");
      check("un compartiment pas encore mesuré : sans taille, jamais 0, en dernier", rows.at(-1)?.bucket === "tout-neuf" && rows.at(-1).storageGB === null && rows.at(-1).objects === null, JSON.stringify(rows.at(-1)));
      check("un compartiment mesuré mais absent de la liste : sa taille, sans résidence", rows.some((r) => r.bucket === "parti-hier" && r.storageGB === 1 && r.residency === null), JSON.stringify(rows));
      check("le coût du stockage : les Go au-delà des 10 gratuits, à 0,015 $ le Go-mois (12 Go : 0,03 $)", line.cost?.status === "estimated" && line.cost.projected === 0.03 && line.cost.currency === "USD" && /operations not counted/.test(line.cost.note), JSON.stringify(line.cost));
      check("aucune lecture de la facturation du fournisseur du stockage", !cf.calls.some((c) => /billing/i.test(c.path)), JSON.stringify(cf.calls.map((c) => c.path)));
    }
    {
      const cf = fakeCloudflare({ token: TOKEN });
      cf.seed("petit", "global");
      cf.storageSamples.push({ max: { payloadSize: 3 * GIB, metadataSize: 0, objectCount: 7 }, dimensions: { bucketName: "petit", datetime: new Date().toISOString() } });
      const st = await storage.openStorage({ projectDir: dir, credential: () => TOKEN, fetchImpl: cf.fetch });
      const line = await q.fetchStorage({ value: st });
      check("sous les 10 Go gratuits : 0 $ estimé", line.cost?.status === "estimated" && line.cost.projected === 0, JSON.stringify(line.cost));
      const empty = fakeCloudflare({ token: TOKEN });
      empty.seed("rien", "global");
      const st2 = await storage.openStorage({ projectDir: dir, credential: () => TOKEN, fetchImpl: empty.fetch });
      const line2 = await q.fetchStorage({ value: st2 });
      check("une taille que personne n'a mesurée : coût indisponible, jamais 0 $", line2.cost?.status === "unavailable" && line2.cost.projected === undefined, JSON.stringify(line2.cost));
    }

    console.log("\n── Le coût du mois chez l'hébergeur ──");
    const WORK = mkdtempSync(join(dir, "travail-"));
    const host = (v) => {
      vercel.configure({ credential: () => "jeton de recette de l'hebergeur", options: { noLocalCli: true, pollSeconds: 0, retryDelays: [0] }, projectDir: WORK, fetchImpl: v.fetch });
      return { value: { module: vercel, provider: "vercel", displayName: "Vercel" } };
    };
    {
      const v = fakeVercel({ token: "jeton de recette de l'hebergeur", teams: [{ id: "team_p", slug: "pro", name: "Pro", plan: "pro" }], charges: [
        { ChargeCategory: "Usage", BilledCost: 10, BillingCurrency: "USD" },
        { ChargeCategory: "Purchase", BilledCost: 20, BillingCurrency: "USD" },
      ] });
      const line = await q.fetchHost(host(v));
      const c = line.cost;
      const day = new Date();
      const start = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 1);
      const fraction = (day - start) / (Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 1) - start);
      check("un plan payant : la facturation du mois lue, ce qui est facturé à ce jour", c?.status === "measured" && c.monthToDate === 30 && c.currency === "USD", JSON.stringify(c));
      check("... l'usage projeté au rythme du mois, le forfait compté une fois (pas de projection le premier jour)", fraction < 1 / 31 ? c?.projected === null : Math.abs(c?.projected - (20 + 10 / fraction)) < 0.02, JSON.stringify(c));
      const asked = v.calls.find((x) => x.path === "/v1/billing/charges");
      check("... du premier du mois à maintenant, pour l'équipe", Boolean(asked) && asked.query?.teamId === "team_p" && /T00:00:00\.000Z$/.test(asked.query?.from ?? "") && Boolean(asked.query?.to), JSON.stringify(asked));
    }
    {
      const v = fakeVercel({ token: "jeton de recette de l'hebergeur", teams: [{ id: "team_h", slug: "h", name: "Hobby", plan: "hobby" }] });
      const line = await q.fetchHost(host(v));
      check("un plan gratuit : 0 $, sans aucun appel à la facturation", line.cost?.status === "free" && line.cost.projected === 0 && !v.calls.some((x) => /billing/.test(x.path)), JSON.stringify(line.cost));
    }
    {
      const v = fakeVercel({ token: "jeton de recette de l'hebergeur", teams: [{ id: "team_p", slug: "pro", name: "Pro", plan: "pro" }], charges: 403 });
      const line = await q.fetchHost(host(v));
      check("une clé qui ne voit pas la facturation : indisponible, avec la raison, jamais 0 $", line.cost?.status === "unavailable" && line.cost.projected === undefined && /role/.test(line.cost.note), JSON.stringify(line.cost));
      const v2 = fakeVercel({ token: "jeton de recette de l'hebergeur", teams: [{ id: "team_p", slug: "pro", name: "Pro", plan: "pro" }], charges: [{ ChargeCategory: "Usage", BilledCost: 1, BillingCurrency: "USD" }, { ChargeCategory: "Usage", BilledCost: 1, BillingCurrency: "EUR" }] });
      const line2 = await q.fetchHost(host(v2));
      check("plusieurs devises : pas additionnées, indisponible", line2.cost?.status === "unavailable" && /several currencies/.test(line2.cost.note), JSON.stringify(line2.cost));
    }

    console.log("\n── Le coût du mois, rassemblé ──");
    {
      const neon = fakeNeon({ organisations: [{ id: "org-f", name: "Gratuite", plan: "free" }] });
      neon.addProject("vitrine", { orgId: "org-f" });
      const db = await dbFacade.openDb({ projectDir: dir, module: neonModule, credential: () => ({ apiKey: "cle de recette neon" }), fetchImpl: neon.fetch });
      const dbLine = await q.fetchDatabase({ value: db });
      check("la base sur son plan gratuit : 0 $", dbLine.cost?.status === "free" && dbLine.cost.projected === 0);
      const cf = fakeCloudflare({ token: TOKEN });
      cf.seed("gros", "global");
      cf.storageSamples.push({ max: { payloadSize: 14 * GIB, metadataSize: 0, objectCount: 1 }, dimensions: { bucketName: "gros", datetime: new Date().toISOString() } });
      const stLine = await q.fetchStorage({ value: await storage.openStorage({ projectDir: dir, credential: () => TOKEN, fetchImpl: cf.fetch }) });
      const v = fakeVercel({ token: "jeton de recette de l'hebergeur", teams: [{ id: "team_p", slug: "pro", name: "Pro", plan: "pro" }], charges: 403 });
      const hostLine = await q.fetchHost(host(v));
      const clockLine = { service: "clock", label: "Horloge de recette (tâches planifiées)", available: true, metrics: [], note: null, breakdown: null };
      const services = [dbLine, stLine, hostLine, clockLine];
      const cost = q.gatherCost(services);
      check("chaque service qui dit son coût en donne une ligne, retirée du service", cost.items.length === 3 && services.every((s) => !("cost" in s)), JSON.stringify(cost.items));
      check("le total n'additionne que ce qui est connu (0 + 0,06 $ ; l'hébergeur indisponible n'y entre pas)", cost.projectedTotal === 0.06 && cost.currency === "USD", JSON.stringify(cost));
      check("... et dit qu'il n'est pas complet", cost.complete === false);
      check("ce qui ne dit rien de son coût est nommé, jamais compté 0", cost.notCounted.length === 1 && /Horloge de recette/.test(cost.notCounted[0]), JSON.stringify(cost.notCounted));
      const src = await import("node:fs").then((fs) => fs.readFileSync(report, "utf8"));
      check("le rapport ne nomme aucun fournisseur dans ce qu'il rassemble", !/cloudflare|vercel|neon|brevo|resend/i.test(src.slice(src.indexOf("export function gatherCost"), src.indexOf("// ─── Main"))));
    }
  }
  if (existsSync(join(SCRIPTS, "..", "skills", "quotas", "SKILL.md"))) {
    console.log("\n── Ce que dit la skill ──");
    const skill = readFileSync(join(SCRIPTS, "..", "skills", "quotas", "SKILL.md"), "utf8");
    // Le solo et l'administrateur, tous deux en anglais depuis R7b-1 (décision 16) : la même phrase,
    // la personne au solo, l'admin dans Enterprise.
    check("une métrique indisponible se montre ❓ avec sa raison, jamais ✅", /`unavailable`/.test(skill) && /❓/.test(skill) && /never ✅/.test(skill));
    check("les trois plus gros buckets quand le stockage chauffe, « pas encore mesuré » jamais 0, en lecture seule", /three largest buckets/.test(skill) && /not measured yet/.test(skill) && /[Rr]ead only/.test(skill));
    check("le coût du mois, seulement sur demande, une estimation jamais la facture, ce qui n'est pas compté nommé", /Step 4 bis/.test(skill) && /only when the (?:person|admin) talks about cost/.test(skill) && /notCounted/.test(skill) && /never the bill/.test(skill));
    check("après le renouvellement de la clé du compte d'envoi, l'horloge reçoit la nouvelle (refresh-secrets)", /renewed the email account's key[^\n]*refresh-secrets/.test(skill));
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) {
  console.error(`${failures} ECHEC(S)`);
  process.exit(1);
}
