#!/usr/bin/env node
// test-alert-key-bounded.mjs - A clock's alert key bounded to sending, behind a flag that is OFF
// (decision of the author, 01/12/2026: prepared now, tried on the bench, turned on for the 3.5.0
// only if the provider accepts it). The email module of the European stack's second service
// (scripts/email/providers/scaleway-tem/, alertKey) makes a key that may only SEND, from ONE
// Project; the clock (scripts/clock/alert-key.mjs, boundedAlertKeyOf) asks for it only when the
// flag is on. Played on the in-memory stand-ins of Scaleway's account and Transactional Email,
// which refuse a key what its policy does not give. The same file in the three harnesses.
//
//   node tests/test-alert-key-bounded.mjs

import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const tem = await load("email/providers/scaleway-tem/index.mjs");
const ak = await load("clock/alert-key.mjs");
const { fakeScalewayAccount } = await load("../tests/fixtures/fake-scaleway-account.mjs");
const { fakeScalewayTem } = await load("../tests/fixtures/fake-scaleway-tem.mjs");

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 400)})`}`);
}
const noNetwork = async (url) => {
  throw new Error(`no network in a recette: ${url}`);
};

// The account, its own key with the rights the stack's key carries, and two sending domains.
const account = fakeScalewayAccount({ passthrough: noNetwork });
const callerApp = [...account.applications.values()][0];
const policyId = randomUUID();
account.policies.set(policyId, { id: policyId, name: "hypervibe-ressources", organization_id: account.organizationId, application_id: callerApp.id, rules: [{ permission_set_names: ["IAMManager", "ProjectManager", "TransactionalEmailFullAccess"], organization_id: account.organizationId }] });
const api = fakeScalewayTem({ account });
const credential = () => ({ accessKeyId: account.callerKey.accessKeyId, secretKey: account.callerKey.secretAccessKey });
tem.configure({ credential, fetchImpl: api.fetch, env: {} });
const P1 = randomUUID();
const P2 = randomUUID();
for (const [name, project] of [["vitrine.fr", P1], ["autre.fr", P2]]) {
  account.projects.set(project, { id: project, name: `hypervibe-${name.split(".")[0]}`, organization_id: account.organizationId, description: "" });
  const id = randomUUID();
  api.domains.set(id, { id, name, project_id: project, status: "checked", created_at: new Date().toISOString() });
}
const send = (secret, project, from) =>
  api.fetch("https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/emails", {
    method: "POST",
    headers: { "x-auth-token": secret, "content-type": "application/json" },
    body: JSON.stringify({ from: { email: from }, to: [{ email: "moi@exemple.fr" }], subject: "Alerte de recette", text: "Une alerte de l'horloge.", html: "<p>Une alerte.</p>", project_id: project }),
  });

try {
  console.log("── Le drapeau ──");
  check("éteint par défaut : aucune horloge ne reçoit de clé bornée, rien n'est demandé au service", ak.boundedAlertKey() === false && (await ak.boundedAlertKeyOf("scaleway-tem", { fields: { projectId: P1 } })) === null);

  console.log("\n── La clé bornée à l'envoi, faite par le module ──");
  const made = await tem.alertKey({ projectId: P1 });
  const app = [...account.applications.values()].find((a) => a.name === tem.ALERT_APP);
  const rights = account.rightsOf(app?.id);
  check("une application à elle (jamais celle d'un projet), une politique qui ne donne que l'envoi, sur le seul Project du canal", Boolean(app) && tem.ALERT_APP === "hypervibe-clock-alerts" && JSON.stringify(rights.sets) === JSON.stringify([tem.SENDING_SET]) && JSON.stringify(rights.projects) === JSON.stringify([P1]), JSON.stringify(rights));
  check("... une clé de cette application, son Project par défaut celui du canal, jamais la clé du compte", made.key.restricted.sending === true && made.key.restricted.project === P1 && account.keys.get(made.key.id)?.application_id === app.id && made.value !== account.callerKey.secretAccessKey);
  check("... comptée parmi aucune clé de projet (projectKeys ne la liste pas)", !(await tem.projectKeys()).some((k) => k.id === made.key.id));
  let r = await send(made.value, P1, "alerts@vitrine.fr");
  check("elle envoie depuis le Project du canal", r.status === 200, String(r.status));
  r = await send(made.value, P2, "alerts@autre.fr");
  check("... et pas depuis un autre Project du compte", r.status === 403, String(r.status));
  r = await api.fetch("https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/domains", { headers: { "x-auth-token": made.value } });
  check("... ni ne lit ni ne gère les domaines du compte", r.status === 403, String(r.status));
  const again = await tem.alertKey({ projectId: P1 });
  const retired = await again.retireOthers();
  check("une nouvelle clé : l'ancienne retirée une fois la nouvelle posée", JSON.stringify(retired) === JSON.stringify([made.key.id]) && !account.keys.has(made.key.id) && account.keys.has(again.key.id));
  await again.takeBack();
  check("... et une clé que l'horloge n'a pas pu garder est reprise", !account.keys.has(again.key.id));
  let e = null;
  try {
    await tem.alertKey({ projectId: "pas-un-project" });
  } catch (x) {
    e = x;
  }
  check("sans l'identifiant du Project : refusé, aucune clé faite", Boolean(e) && /Project/.test(e.message));

  console.log("\n── Le chemin de l'horloge, allumé le temps de la recette ──");
  ak.useBoundedAlertKeyForRecette(true, { open: async () => ({ module: tem }) });
  try {
    const got = await ak.boundedAlertKeyOf("scaleway-tem", { fields: { projectId: P2 } });
    check("allumé : le nom que dit la description d'alerte, la valeur de la clé bornée au Project du canal", got?.name === "SCALEWAY_TEM_ALERT_KEY" && got.key.restricted.project === P2 && (await send(got.value, P2, "alerts@autre.fr")).status === 200);
    check("... un canal sans son Project : la clé du compte, comme avant", (await ak.boundedAlertKeyOf("scaleway-tem", {})) === null);
  } finally {
    ak.useBoundedAlertKeyForRecette(false);
  }
  check("éteint de nouveau après la recette", ak.boundedAlertKey() === false);
} catch (x) {
  check("la recette s'est jouée jusqu'au bout", false, x?.stack ?? x);
}

console.log(`\n${checks - failures}/${checks} vérifications`);
process.exit(failures ? 1 : 0);
