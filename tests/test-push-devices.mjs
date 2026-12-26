#!/usr/bin/env node
// test-push-devices.mjs - Push notifications: a person turns them on on each of their devices.
//
// The table and the sending already took several devices per account, but the button asked "does
// this account have a device?" and hid itself everywhere as soon as one had said yes: the phone
// could no longer be added after the computer (22/12/2026). The router and the button's reading of
// its own device are played here, from the templates.
//
//   node --import ./tests/_no-real-vault.mjs tests/test-push-devices.mjs

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const lire = (rel) => readFileSync(join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");
let checks = 0;
let failures = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? `   (${String(detail).slice(0, 400)})` : ""}`);
}
const WORK = mkdtempSync(join(tmpdir(), "hv-push-"));

const FAKES = `
export const pushSubscriptions = { userId: "userId", endpoint: "endpoint", createdAt: "createdAt" };
export const eq = (c, v) => (r) => r[c] === v;
export const and = (...l) => (r) => l.every((f) => f(r));
export const desc = (c) => c;
export const isPushServiceEndpoint = () => true;
const any = new Proxy(() => any, { get: () => any });
export const z = any;
const proc = (f) => (input, ctx) => f({ input, ctx });
const procedure = { mutation: proc, query: proc, input: () => procedure };
export const protectedProcedure = procedure;
export const createTRPCRouter = (r) => r;
`;

try {
  writeFileSync(join(WORK, "package.json"), '{"type":"module"}');
  writeFileSync(join(WORK, "fakes.mjs"), FAKES);
  writeFileSync(join(WORK, "router.ts"), lire("templates/push/push-router.ts").replace(/from "[^"]+";/g, 'from "./fakes.mjs";'));
  const { pushRouter } = await import(pathToFileURL(join(WORK, "router.ts")).href);
  let rows = [];
  const reads = [];
  const db = {
    query: { pushSubscriptions: { findFirst: async (q) => rows.find(q.where), findMany: async (q) => (reads.push(q), rows.filter(q.where).slice(0, q.limit ?? Infinity)) } },
    insert: () => ({ values: async (v) => void rows.push(v) }),
    update: () => ({ set: (v) => ({ where: async (w) => rows.filter(w).forEach((r) => Object.assign(r, v)) }) }),
    delete: () => ({ where: async (w) => void (rows = rows.filter((r) => !w(r))) }),
  };
  const as = (id) => ({ db, session: { user: { id } } });
  const device = (endpoint) => ({ endpoint, p256dh: "k", auth: "a" });

  console.log("── Le routeur ──");
  await pushRouter.subscribe(device("ordi"), as("ana"));
  const phone = await pushRouter.status({ endpoint: "telephone" }, as("ana"));
  check("l'ordinateur abonné, le téléphone ne l'est pas encore : le routeur le dit", phone.subscribed === false && phone.devices === 1, JSON.stringify(phone));
  await pushRouter.subscribe(device("telephone"), as("ana"));
  check("le second appareil s'ajoute, le premier reste", rows.length === 2 && (await pushRouter.status({ endpoint: "telephone" }, as("ana"))).subscribed && (await pushRouter.status({ endpoint: "ordi" }, as("ana"))).subscribed);
  check("l'appareil d'un autre compte n'est jamais dit à soi", (await pushRouter.status({ endpoint: "ordi" }, as("bob"))).subscribed === false);
  const old = await pushRouter.status(undefined, as("ana"));
  check("un bouton d'avant, qui ne nomme pas son appareil, reçoit la même réponse qu'avant", old.subscribed === true && old.devices === 2);
  check("la lecture nomme ses colonnes et sa borne, sans les clés des appareils", reads.every((q) => q.limit > 0 && q.columns && !q.columns.auth && !q.columns.p256dh));
  await pushRouter.unsubscribe({ endpoint: "ordi" }, as("ana"));
  check("retirer un appareil laisse l'autre", rows.length === 1 && rows[0].endpoint === "telephone");

  console.log("── Le bouton ──");
  const button = lire("templates/push/enable-notifications.tsx");
  const fn = /async function deviceEndpoint\(\)[\s\S]*?\n\}\n/.exec(button)?.[0];
  check("le bouton lit l'abonnement de cet appareil", Boolean(fn));
  if (fn) {
    const play = (registration) => new Function("navigator", `${fn.replace(": Promise<string | null>", "")} return deviceEndpoint();`)({ serviceWorker: { getRegistration: async () => registration, get ready() { throw new Error("ready never settles without a service worker"); } } });
    check("... son adresse quand il en a un", (await play({ pushManager: { getSubscription: async () => ({ endpoint: "telephone" }) } })) === "telephone");
    check("... aucune quand il n'en a pas, ou sans service worker (en développement), sans attendre", (await play({ pushManager: { getSubscription: async () => null } })) === null && (await play(undefined)) === null);
  }
  check("... et demande au serveur pour lui, pas pour le compte", /api\.push\.status\.useQuery\(\s*\{ endpoint: endpoint \?\? "" \}/.test(button) && !/useQuery\(undefined/.test(button));

  console.log("── La skill ──");
  const skill = lire("skills/add-push-notification/SKILL.md");
  const zero = skill.slice(skill.indexOf("## Step 0"), skill.indexOf("## Step 1"));
  check("à la relance, le bouton se reprend avec son routeur, sans toucher aux abonnements", /push-router\.ts/.test(zero) && /enable-notifications\.tsx/.test(zero) && /subscriptions already recorded/.test(zero));
} catch (e) {
  failures += 1;
  console.log(`FAIL la recette s'est arrêtée : ${e?.stack ?? e}`);
} finally {
  rmSync(WORK, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} ECHEC(S) sur ${checks}` : `\n${checks} vérifications, toutes bonnes`);
process.exit(failures ? 1 : 0);
