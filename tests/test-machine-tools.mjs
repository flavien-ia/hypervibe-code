#!/usr/bin/env node
// test-machine-tools.mjs - What a machine runs and what /start-hypervibe-code asks of it (lot 8, step 6e), the same
// recette in the three harnesses, each read on its own terms:
//   - wrangler never signs in to an account: no /start-hypervibe-code runs `wrangler whoami` nor sends the person to
//     `wrangler login`, and the audit of the tools never probes its sign-in (it always said
//     "logged-out", the key coming from the vault each time wrangler runs); the zone's key is
//     validated by its facade, never by `tokens/verify`, which only says a token is active;
//   - the collaborator's machine runs no wrangler at all (C5, C6, C21): /start-hypervibe-code neither installs it nor
//     waits for it, the audit leaves it out, and what only it needed is gone, with the readers of the
//     organisation's global keys (C22); the collaborator's vault helpers offer no organisation key
//     (C12); /transfer-project lists what stays on the person's accounts (C33); /install-project
//     says a synced folder before cloning into it; /prof and /bootstrap say what is the
//     administrator's (C14, C23).
// Reads the harness's files; /transfer-project's list is read on a temporary project.
//
//   node tests/test-machine-tools.mjs

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
import { startText } from "./_start-texts.mjs";
// Le nom du dossier du harnais dans la couture : le manifeste d'un harnais d'organisation porte hypervibe-code-enterprise-<h> depuis la 3.5.0.
const HARNESS = JSON.parse(readFileSync(join(ROOT, ".claude-plugin", "plugin.json"), "utf8")).name.replace(/^hypervibe-code-enterprise-/, "hypervibe-enterprise-").replace(/^hypervibe-code$/, "hypervibe");
const COLLAB = HARNESS === "hypervibe-enterprise-collab";
const read = (...p) => (existsSync(join(ROOT, ...p)) ? readFileSync(join(ROOT, ...p), "utf8") : "");

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${detail})`}`);
}

console.log(`── wrangler ne se connecte jamais à un compte (${HARNESS}) ──`);
const start = startText(ROOT);
const audit = read("scripts", "audit-clis.mjs");
check("/start-hypervibe-code ne lance jamais wrangler whoami, ni ne renvoie vers wrangler login", start.length > 0 && !/^\s*wrangler (whoami|login|logout)\b/m.test(start) && !/`wrangler logout` then `wrangler login`/.test(start));
check("l'audit des outils ne sonde jamais la connexion de wrangler", audit.length > 0 && !/login: "wrangler whoami"/.test(audit));
if (!/collab/.test(HARNESS)) check("l'audit lit l'outil de l'horloge dans son module, une fois, et n'en nomme aucun (8f)", /toolsOf\("clock", "the shared clock"\)/.test(audit) && /\.\.\.clockTools,/.test(audit) && !/name: "wrangler"/.test(audit));
if (!COLLAB) {
  check("/start-hypervibe-code valide la clé de la zone par sa façade, jamais par tokens/verify", !/tokens\/verify/.test(start) && start.includes('dns/dns.mjs" status'));
  // Revue finale, 20/10/2026 (6.39) : un coffre fermé n'est jamais « pas de clé » pour wrangler, qui
  // déploierait alors avec sa propre session (un autre compte, ou aucun).
  const { envLines } = await import(pathToFileURL(join(ROOT, "scripts", "wrangler-env-init.mjs")).href);
  const lin = { os: "linux", home: "/maison", exists: () => false };
  const shut = envLines({ read: () => { throw Object.assign(new Error("closed"), { code: 2 }); }, readEnv: () => "cle-de-l-environnement", ...lin });
  check("wrangler-env-init : un coffre fermé n'exporte aucune clé, pas même celle de l'environnement, sort en 2 et le dit (revue finale 6.39)", shut.code === 2 && shut.lines.join("\n") === "export HV_ZONE_KEY=closed", JSON.stringify(shut));
  const fromVault = envLines({ read: () => "cle-du-coffre", readEnv: () => null, ...lin });
  check("... la clé du coffre exportée, et dite venir du coffre", fromVault.code === 0 && fromVault.lines.includes("export CLOUDFLARE_API_TOKEN='cle-du-coffre'") && fromVault.lines.includes("export HV_ZONE_KEY=vault"), JSON.stringify(fromVault));
  const none = envLines({ read: () => { throw Object.assign(new Error("absent"), { code: 4 }); }, readEnv: () => null, ...lin });
  check("... aucune clé nulle part : dit (none), rien d'exporté", none.code === 0 && none.lines.join("\n") === "export HV_ZONE_KEY=none", JSON.stringify(none));
  const domainText = read("skills", "add-domain", "SKILL.md");
  check("/add-domain ne touche ni ne redéploie un Worker qu'avec la clé du coffre ou de l'environnement, jamais avec la session de wrangler (revue finale 6.39)", /elif \[ "\$HV_ZONE_KEY" != vault \] && \[ "\$HV_ZONE_KEY" != env \]; then/.test(domainText) && /CF_WORKERS_FIX=key_closed/.test(domainText));
  if (HARNESS === "hypervibe") check("/add-cron (solo) ne met un ancien Worker en sommeil qu'avec la clé du coffre ou de l'environnement (revue finale 6.39)", /Only when it sets `HV_ZONE_KEY` to `vault` or `env`: `closed` \(open the vault first\) or `none` \(no key: `\/start-hypervibe-code`\) means no deployment/.test(read("skills", "add-cron", "SKILL.md")));
}

if (COLLAB) {
  console.log("\n── Le poste du collaborateur ne fait tourner aucun wrangler (C5, C6, C21, C22) ──");
  check("/start-hypervibe-code ne l'installe ni ne l'attend", !/wrangler/i.test(start));
  check("l'audit ne le compte plus", !/name: "wrangler"/.test(audit));
  const gone = ["skills/_setup-wrangler", "scripts/wrangler-env-init.mjs", "scripts/_read-project-cf-token.mjs", "scripts/_read-user-env.mjs", "scripts/_write-user-env.mjs"].filter((p) => existsSync(join(ROOT, p)));
  check("ce qui ne servait qu'à lui, et les lecteurs des clés globales de l'organisation, sont partis", gone.length === 0, gone.join(", "));
  check("check-deps n'a plus le contrôle cloudflare", !/checkCloudflare|cloudflare: check/.test(read("scripts", "check-deps.mjs")));
  check("ni /bootstrap ni /clean ne comptent sur lui parmi les outils que Claude lance", !/wrangler/i.test(read("skills", "bootstrap", "SKILL.md")) && !/wrangler/i.test(read("skills", "clean", "SKILL.md")));

  console.log("\n── Les aides du coffre n'offrent aucune clé de l'organisation (C12) ──");
  const get = read("skills", "_get-secret", "SKILL.md");
  const collect = read("skills", "_collect-secret", "SKILL.md");
  check("_get-secret ne lit ni ne range une clé de l'organisation", !/get CLOUDFLARE|--name CLOUDFLARE|`RESEND`|`BREVO`|`HOSTINGER`/.test(get) && get.includes("`PAGESPEED`"));
  check("le préalable du coffre dit ce que le coffre du collaborateur contient, et ce qu'il ne contient jamais", read("skills", "_ensure-vault", "SKILL.md").includes("ne sont jamais dans ton coffre") && !/wrangler-env-init/.test(read("skills", "_ensure-vault", "SKILL.md")));
  check("_collect-secret dit ces clés à l'administrateur", /### Resend - API Key  ·  \*the administrator's\*/.test(collect) && /### Brevo - API Key  ·  \*the administrator's\*/.test(collect) && /### Cloudflare - API Token  ·  \*the administrator's\*/.test(collect));

  console.log("\n── /transfer-project dit ce qui reste sur les comptes de la personne (C33) ──");
  const dir = mkdtempSync(join(tmpdir(), "hv-transfer-"));
  try {
    mkdirSync(join(dir, ".hypervibe"), { recursive: true });
    writeFileSync(join(dir, ".hypervibe", "resources.json"), JSON.stringify({ resources: [
      { kind: "dns-record", name: "rec-1", fields: { zone: "exemple.fr", type: "CNAME", reason: "site" } },
      { kind: "email-route", name: "contact@exemple.fr", fields: { zone: "exemple.fr" } },
      { kind: "email-domain", name: "exemple.fr" },
      { kind: "neon-project", name: "base-du-projet" },
    ] }));
    const { leftoversOf } = await import(pathToFileURL(join(ROOT, "scripts", "transfer-project.mjs")).href);
    const left = leftoversOf(dir);
    check("le DNS et l'email du projet listés, par leur nom, rien d'autre", left.state === "read" && left.items.length === 3 && left.items.every((i) => ["dns-record", "email-route", "email-domain"].includes(i.kind)) && left.items.find((i) => i.kind === "dns-record")?.zone === "exemple.fr", JSON.stringify(left));
    writeFileSync(join(dir, ".hypervibe", "resources.json"), "{ illisible");
    check("un manifeste illisible est dit, jamais pris pour vide", leftoversOf(dir).state === "unreadable");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const transfer = read("skills", "transfer-project", "SKILL.md");
  check("le rapport et « ce que cette commande ne fait pas » le disent", transfer.includes("`leftovers`") && transfer.includes("**Le DNS et l'email du domaine**"));

  console.log("\n── /install-project, /prof et /bootstrap ──");
  const install = read("skills", "install-project", "SKILL.md");
  check("/install-project regarde si le dossier est synchronisé avant de cloner", install.includes("cwd.synced") && install.indexOf("cwd.synced") < install.indexOf('apply-bienvenue.mjs" --project'));
  const prof = read("skills", "prof", "SKILL.md");
  check("/prof ne présente plus /new-email-address comme un geste du collaborateur, ni l'envoi comme toujours Resend", !/^> - \*\*\/new-email-address\*\* - Crée/m.test(prof) && !/via Resend/.test(prof));
  check("/bootstrap n'envoie plus le collaborateur dans le tableau de bord d'un expéditeur", !/dashboard Resend|tableau de bord Resend/.test(read("skills", "bootstrap", "SKILL.md")));
}

console.log(`\n${checks - failures}/${checks} checks`);
process.exitCode = failures ? 1 : 0;
