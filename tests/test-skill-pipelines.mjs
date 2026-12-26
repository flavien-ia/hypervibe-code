#!/usr/bin/env node
// test-skill-pipelines.mjs - What a skill reads as a success is the step's own status.
//
// A defect published until 3.4.1 (lot 6 bis, 05/10/2026): /add-domain announced a Worker
// "redeployed" when its deployment had failed: the status it read was the one of `tail`, at the
// end of the pipeline, which is always 0. (The conversion into a monorepo this recette also held
// left the harness with the lot 6 bis, step 3d: a process lives beside the site, which never
// moves; test-process-skills.mjs holds that no skill converts a project any more.)
// No network: the skills are read.
//
//   node tests/test-skill-pipelines.mjs

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
import { startText } from "./_start-texts.mjs";
const read = (...parts) => readFileSync(join(ROOT, ...parts), "utf8").replace(/\r\n/g, "\n");

let checks = 0;
let failures = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).slice(0, 300)})` : ""}`);
}

console.log("── Un déploiement lu à travers un tube ──");
const offenders = [];
let seen = 0;
for (const skill of readdirSync(join(ROOT, "skills"))) {
  const file = join("skills", skill, "SKILL.md");
  if (!existsSync(join(ROOT, file))) continue;
  read(file).split("\n").forEach((line, i) => {
    // A deployment whose output is cut by tail or head, its status then read by && or ||.
    if (/\bdeploy\b[^|]*\|\s*(tail|head)\b/.test(line)) {
      seen += 1;
      if (!/pipefail/.test(line)) offenders.push(`${file}:${i + 1}`);
    }
  });
}
check("no skill reads a deployment's success on the status of tail or head (pipefail)", offenders.length === 0, offenders.join(", "));
if (existsSync(join(ROOT, "skills", "add-domain", "SKILL.md"))) {
  check("... and /add-domain's redeployment of a Worker is among those read", seen > 0 && /set -o pipefail;[^\n]*wrangler deploy/.test(read("skills", "add-domain", "SKILL.md")));
}

const ADD_DOMAIN = join("skills", "add-domain", "SKILL.md");
if (existsSync(join(ROOT, ADD_DOMAIN))) {
  // Since lot 8 (step 5b) a registrar is reached through its facade, its module detected in the
  // domain's registration data: no sub-skill per registrar any more, and none may come back beside
  // the modules (two ways to the same registrar end up disagreeing).
  console.log("\n── Chaque registraire passe par sa façade ──");
  const add = read(ADD_DOMAIN);
  check("/add-domain detects the registrar and switches the nameservers through the registrar's facade", /node "\$REGISTRAR" detect <domain>/.test(add) && /node "\$REGISTRAR" set-name-servers <domain>/.test(add) && !/_dns-[a-z]/.test(add));
  const left = readdirSync(join(ROOT, "skills")).filter((d) => d.startsWith("_dns-") && existsSync(join(ROOT, "skills", d, "SKILL.md")) && /nameserver/i.test(/^description:(.*)$/m.exec(read("skills", d, "SKILL.md"))?.[1] ?? ""));
  check("... and no registrar's sub-skill is left beside the modules", left.length === 0, left.join(", "));
  const modules = readdirSync(join(ROOT, "scripts", "registrar", "providers")).filter((p) => existsSync(join(ROOT, "scripts", "registrar", "providers", p, "index.mjs")));
  const sheetless = modules.filter((p) => !existsSync(join(ROOT, "scripts", "registrar", "providers", p, "SETUP.md")));
  check("... every registrar's module has its setup sheet (the procedures /add-domain shows)", modules.length >= 10 && sheetless.length === 0, sheetless.join(", "));
  const step6 = add.search(/^## Step 6\b/m);
  const dnssec = add.indexOf("**Never run Step 6 while the domain is signed.**");
  check("... no switch while the registry signs the domain (DNSSEC), said before Step 6", dnssec > 0 && dnssec < step6 && /node "\$DNS" cut <domain>/.test(add.slice(0, step6)));
  check("... www attached with a permanent redirect to the domain, in the project's code when the host keeps none", /domain attach "www\.<domain>" --redirect-to "<domain>"/.test(add) && /redirectIn: "code"/.test(add) && /permanent: true/.test(add));
  check("... the clock's routes follow the domain (rule 6, S15), the Workers of an earlier version redeployed with the vault's key (S13)", /clock\.mjs" retarget --project <PROJECT_NAME> --to-origin "https:\/\/<domain>"/.test(add) && /wrangler-env-init\.mjs/.test(add) && !/npx wrangler deploy/.test(add));
}

const ADD_EMAIL = join("skills", "add-email", "SKILL.md");
const NEW_ADDRESS = join("skills", "new-email-address", "SKILL.md");
if (existsSync(join(ROOT, ADD_EMAIL)) && existsSync(join(ROOT, NEW_ADDRESS))) {
  // Lot 8, step 5c: the sender and the routing of addresses through their facades.
  console.log("\n── L'envoi et la réception passent par leurs façades ──");
  const mail = read(ADD_EMAIL);
  const routing = read(NEW_ADDRESS);
  check("/add-email chooses the sender by the facade's rule, proposed and never taken in silence", /node "\$EMAIL" which --project-dir/.test(mail) && /proposed\.reason/.test(mail) && /ambiguous: true/.test(mail));
  check("... gives the project a key of its own (D1): made by the facade, or by a person once relaxed, through the masked window", /node "\$EMAIL" project-key "<PROJECT_NAME>"/.test(mail) && /node "\$EMAIL" relax --provider/.test(mail) && /launch\.mjs" collect-env/.test(mail));
  check("... and sets an address at a domain through the facades, never announced verified before the sender says so", /node "\$EMAIL" add-domain <domain>/.test(mail) && /node "\$EMAIL" publish-records <domain>/.test(mail) && /node "\$EMAIL" verify-domain <domain>/.test(mail) && /Never announce a domain as verified/.test(mail));
  check("/new-email-address reads the destinations, adds the rule and the catch-all through the zone's facade", /node "\$DNS" destinations --add <dest>/.test(routing) && /node "\$DNS" forwarding add <domain> --from <prefix>@<domain> --to <dest>/.test(routing) && /node "\$DNS" forwarding catch-all <domain> --to <dest>/.test(routing));
  const direct = [[ADD_EMAIL, mail], [NEW_ADDRESS, routing]].filter(([, t]) => /api\.resend\.com|api\.brevo\.com|api\.cloudflare\.com|_dns-(?:resend|brevo)\b/.test(t)).map(([f]) => f);
  check("... and neither calls a sender's nor the zone host's API by curl, nor a former sub-skill", direct.length === 0, direct.join(", "));
  const contact = read("skills", "_create-contact-page", "SKILL.md");
  check("_create-contact-page reads the site's folder, never the one the session stands in (S46)", /node "\$EMAIL" which --project-dir "<WEB_DIR>"/.test(contact) && /cd "<WEB_DIR>" && node "\$\{CLAUDE_SKILL_DIR\}\/\.\.\/\.\.\/scripts\/check-deps\.mjs" i18n/.test(contact) && /"<WEB_DIR>\/\.env"/.test(contact) && !/grep -E "\^\$\{SENDER_EMAIL_VAR\}=" \.env/.test(contact));
  const push = read("skills", "add-push-notification", "SKILL.md");
  check("add-push-notification takes an address someone reads for its subject, never one composed from the domain (n° 17)", /VAPID_SUBJECT=mailto:<project contact email>/.test(push) && /Never an address composed from the domain/.test(push) && !/mailto:contact@<domain>/.test(push));
}

{
  // Lot 8, step 8e (the author's decision of 16/10/2026; S38 before it): /start-hypervibe-code writes no line of the
  // account's key by hand. It reads the key, its lines and its page in the modules, through
  // account-keys.mjs, whose own recette holds that every line a module declares is there
  // (test-account-keys.mjs); what is particular to the provider comes from the modules' sheets.
  const start = startText(ROOT).replace(/\r\n/g, "\n");
  if (start) {
    const byHand = start.split("\n").filter((l) => /^>\s+- (?:Account|User|Zone) · /.test(l));
    // 19/11/2026: the person's /start-hypervibe-code is an orchestrator (scripts/stack/readiness.mjs). A key is
    // composed for EVERY capability of the stack that works with it (--item), never for three
    // capabilities named by hand: made for the zone, the storage and the clock alone, the key of
    // an account that also hosts the site and the database sent the person back to its console up
    // to five times. A harness whose /start-hypervibe-code still carries everything keeps its own call.
    const orchestrated = existsSync(join(ROOT, "scripts", "stack", "readiness.mjs")) && /stack\/readiness\.mjs" check/.test(start);
    check("/start-hypervibe-code reads the account key's lines in the modules (account-keys.mjs), and writes none by hand (8e)", (orchestrated ? /scripts\/stack\/account-keys\.mjs" --no-project --item <item>/.test(start) && !/account-keys\.mjs"? --no-project --for dns,storage,clock/.test(start) : /scripts\/stack\/account-keys\.mjs" --no-project --for dns,storage,clock/.test(start)) && start.includes("<each line of `rights`, in this order>") && byHand.length === 0, byHand.join(" | "));
    check("/start-hypervibe-code names no tool of the clock: its command line is read in clock.mjs requirements, the machine's clock (8f, final review 4.4)", (orchestrated ? /items of kind `tool`/.test(start) && start.includes("`login: null` in the `clis` of `clock.mjs requirements --machine`") : start.includes('scripts/clock/clock.mjs" requirements --machine` names it in `clis`')) && !/wrangler/i.test(start));
    check("... files it under the item and the fields the modules name, and reads the modules' sheets before writing the message", start.includes('launch.mjs" add --lang <LANG> --name <item> --service "<service>" --fields "<vaultFields>"') && !/--name CLOUDFLARE/.test(start) && start.indexOf("read the `procedure` of each module in `from`") < start.indexOf("<each line of `rights`, in this order>"));
  }
}

{
  // Lot 8, step 5d: the keys and the alerts, each described once where its module says it (S27,
  // S30, S38, S43), and a user's two reports of 13/10/2026.
  console.log("\n── Les clés, les alertes et l'arrivée (5d) ──");
  const skill = (name) => (existsSync(join(ROOT, "skills", name, "SKILL.md")) ? read("skills", name, "SKILL.md") : "");
  const start = startText(ROOT).replace(/\r\n/g, "\n");
  const quotas = skill("quotas");
  const rotate = skill("rotate-secret");
  const collect = skill("_collect-secret");
  const bootstrap = skill("bootstrap");
  const channel = (t) => /scripts\/email\/email\.mjs" alert-channel --provider <that sender>/.test(t) && /--email-provider <the sender's provider>/.test(t) && !/--email-provider <brevo\|resend>/.test(t);
  if (start && quotas) check("/start-hypervibe-code and /quotas take the clock's alert channel the email facade proposes, for whichever sender (S27)", channel(start) && channel(quotas));
  if (rotate) {
    check("/rotate-secret renews a project's sending key as the project's own (D1, S30): the facade makes the new one, revokes the older, never touches another project's", /email\.mjs" rotate-project-key "<PROJECT_NAME>" --project-dir "<WEB_DIR>"/.test(rotate) && /\*\*never pushed into a project\*\*/.test(rotate) && !/app\.brevo\.com\/security\/api-keys|resend\.com\/api-keys/.test(rotate));
    check("... and never files it in the vault as the account's key (Step 4bis names the account's key by the facade, never by a project's variable)", /\*\*never Step 4bis\*\*/.test(rotate) && /\*\*never from a project's variable\*\*/.test(rotate) && !/`BREVO_API_KEY`→|`RESEND_API_KEY`→/.test(rotate));
  }
  if (collect) check("_collect-secret describes neither a sender's account key nor the account's key itself: it points at the facades and at the composer of the account's keys (S38, 8e)", /email\.mjs" requirements --provider <the sender>/.test(collect) && /scripts\/stack\/account-keys\.mjs" --for dns,storage,clock/.test(collect) && !/app\.brevo\.com\/security\/api-keys|resend\.com\/api-keys|Workers Scripts:Edit, R2:Edit/.test(collect));
  if (start) {
    // The payment card is the storage module's to say (its sheet, read before the lines), since 8e.
    const storageSheet = existsSync(join(ROOT, "scripts", "storage", "providers", "r2", "SETUP.md")) ? read("scripts", "storage", "providers", "r2", "SETUP.md") : "";
    const keySection = storageSheet.slice(storageSheet.indexOf("{#key}"), storageSheet.indexOf("{#account}"));
    check("/start-hypervibe-code says the provider asks for a payment card for its storage, read in the storage's sheet before the lines (a user, 13/10/2026)", /payment card the first time its file storage \(R2\) is turned on/.test(keySection) && /a payment card asked the first time a service is turned on/.test(start) && start.indexOf("read the `procedure` of each module in `from`") < start.indexOf("<each line of `rights`, in this order>"));
    check("... and promises no record-by-record guidance it does not give: the records are given, to add by hand (S43), said now by the sender's setup sheet, where the domain is left for later (7e)", !/record by record/.test(start) && /give\s+them, record by record, to add by hand/.test(read("scripts", "email", "providers", "brevo", "SETUP.md")));
  }
  if (bootstrap) check("/bootstrap never proposes a projects folder in a sync tool's folder, says so before creating anything, and lets the person decide (a user, 13/10/2026)", /detect-projects-dir\.mjs" --cwd "\$\(pwd\)"/.test(bootstrap) && /- \*\*`syncedAside` is not empty\*\*, whatever the case above → say it before\n  anything is created/.test(bootstrap) && /The person decides\./.test(bootstrap) && /say the risk once, then do as they say/.test(bootstrap));
}

{
  // Lot 8, step 5e (decision D2): what a project leaves in the DNS and the email is shown one by one
  // and kept unless named; what /add-domain writes in a zone enters the project's manifest.
  const skill = (name) => (existsSync(join(ROOT, "skills", name, "SKILL.md")) ? read("skills", name, "SKILL.md") : "");
  const del = skill("delete-project");
  const add = skill("add-domain");
  if (del) {
    console.log("\n── Ce que le projet laisse dans le DNS et l'email (5e) ──");
    check("/delete-project lists what the project leaves in the DNS and the email in a section of its own, kept unless the person names it", /### 2\.1e Section "🟣 What the project leaves in the DNS and the email \(kept unless you name it\)"/.test(del) && /Options: `Keep all of it` \(first\) \/ `Name what to remove`/.test(del) && !/Keep the DNS/.test(del));
    check("... passes the items named by what the inventory calls them, and never through \"all\"", /--dns-records <recordId,\.\.\.>/.test(del) && /--zones <zone name,\.\.\.>/.test(del) && /--routes <the rule's id,\.\.\.>/.test(del) && /--workers <id,\.\.\.>/.test(del) && /never holds what section 2\.1e lists/.test(del));
    check("... revokes the project's own sending key with it (email-keys), and names no sender's variable itself (S33)", /"email-keys"/.test(del) && !/RESEND_SENDER_EMAIL|BREVO_SENDER_EMAIL/.test(del));
  }
  // B4 (bench's inventory, 20/10/2026): written without --replace first, which only follows a
  // refusal naming conflicts, on the person's word; the guard asked for nothing otherwise.
  if (add) check("/add-domain's writes in a zone name the project and what they are for (recorded in its manifest), first without --replace (B4; a third since 20/11/2026: the stack without a zone host)", (add.match(/put <(?:domain|name)> --purpose site --project-dir "<WEB_DIR>"/g) ?? []).length === 3 && !/put <(?:domain|name)> --replace/.test(add));
}

{
  // Lot 8, step 5f (S42): /gsc's verification record through the facades.
  const gsc = existsSync(join(ROOT, "skills", "gsc", "SKILL.md")) ? read("skills", "gsc", "SKILL.md") : "";
  if (gsc) {
    console.log("\n── La vérification de /gsc par les façades (5f) ──");
    check("/gsc reads who serves the domain, then writes its verification by the zone's facade (recorded as the project's) or the registrar's, else gives it by hand", /node "\$DNS" cut <domain>/.test(gsc) && /node "\$DNS" put <domain> --purpose verification --project-dir/.test(gsc) && /node "\$REGISTRAR" put-record <apex> --provider <servedBy\.provider>/.test(gsc) && /### 2\.3 - Anywhere else/.test(gsc));
    check("... never by Cloudflare's API by hand, never into a zone it did not find, and a refusal is never put down to propagation", !/api\.cloudflare\.com|CFTOK|ZONE=/.test(gsc) && /\*\*Never go on to Step 2\.4 as if it were written\*\*/.test(gsc));
  }
}

{
  // Lot 8, step 5f (S41): the documentation pages say what the skills do since lot 8.
  const STALE = /76\.76\.21\.21|cname\.vercel-dns\.com|vercel domains add|resend\.com\/api-keys|Keep the DNS|garder le DNS|Python (?:est utilisé|is used)|token Cloudflare|Cloudflare token|DNS Cloudflare|Cloudflare DNS/i;
  const pages = [];
  for (const skill of ["add-domain", "delete-project", "add-email", "new-email-address", "gsc", "save-project", "quotas", "rotate-secret"]) {
    for (const page of ["DOC.md", "DOC.fr.md"]) if (existsSync(join(ROOT, "skills", skill, page))) pages.push([`${skill}/${page}`, read("skills", skill, page)]);
  }
  if (pages.length) {
    const stale = pages.filter(([, t]) => STALE.test(t)).map(([name, t]) => `${name}: ${STALE.exec(t)[0]}`);
    check("the documentation of the skills lot 8 rewired describes them as they are: no host value typed by hand, no sender's keys page, no \"keep the DNS\" (S41)", pages.length >= 14 && stale.length === 0, stale.join(", "));
  }
}

{
  // Lot 8, step 6a (A13): a presence check of a key in the vault never hides a closed vault behind
  // "missing": a new key would be filed over the old one, the old one still valid at its provider.
  const hiding = [];
  for (const d of readdirSync(join(ROOT, "skills"))) {
    const f = join(ROOT, "skills", d, "SKILL.md");
    if (existsSync(f) && /(?:vault\.mjs"?|"\$VAULT") get [^\n]*>\s*\/dev\/null 2>&1(?: *;? *\})? *(?:&&|\|\|)/.test(readFileSync(f, "utf8"))) hiding.push(d);
  }
  check("no presence check of a key in the vault hides a closed vault behind \"missing\" (A13)", hiding.length === 0, hiding.join(", "));
}

{
  // Lot 8, step 6c: the privacy catalog holds no entry a module supplies (A43, S37): the storage's
  // module words its own for the residency of its bucket, and a catalog's entry replaced it.
  const catalog = readFileSync(join(ROOT, "scripts", "update-privacy-policy.mjs"), "utf8");
  check("the privacy catalog holds no entry the storage's module supplies (A43)", !/"cloudflare-r2": \{/.test(catalog));
}

console.log(`\n${checks - failures}/${checks} checks`);
process.exitCode = failures ? 1 : 0;
