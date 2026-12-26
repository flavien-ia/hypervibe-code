#!/usr/bin/env node
// test-key-page-fill.mjs - The account key's page with every line already ticked (report of the
// 3.4.29 / 2.5.8 corrective, lot 8's account-keys.mjs). A provider's page that fills itself from its
// address drops a key it does not know WITHOUT A WORD, so this recette holds:
//   - account-keys.mjs composes the page only when every line has its key, and when the modules
//     that share the key agree on the page's shape; otherwise it gives none and names what lacks;
//   - the page carries exactly the key's lines, and the name it is given;
//   - each module that declares a page gives a key to each of its own lines, at the line's level;
//   - with the stack this harness resolves by default, the page is composed;
//   - /start-hypervibe-code opens it after the sign-in, keeps the recipe by hand as its fallback, and says the
//     screenshot to send.
// Fixtures only: no network, no vault.
//
//   node tests/test-key-page-fill.mjs

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = join(ROOT, "scripts");
import { startText } from "./_start-texts.mjs";
const { accountKeys } = await import(pathToFileURL(join(SCRIPTS, "stack", "account-keys.mjs")).href);
const read = (...p) => (existsSync(join(ROOT, ...p)) ? readFileSync(join(ROOT, ...p), "utf8") : "");

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${detail})`}`);
}
const decode = (url, list = "permissionGroupKeys") => {
  const u = new URL(url);
  return { u, keys: JSON.parse(u.searchParams.get(list) ?? "[]") };
};

console.log("── Chaque module qui décrit sa page donne une clé à chacune de ses lignes ──");
const LEVEL = { Read: "read", Edit: "edit", Purge: "purge" };
const declaring = [];
for (const capability of readdirSync(SCRIPTS).filter((c) => existsSync(join(SCRIPTS, c, "providers")))) {
  for (const provider of readdirSync(join(SCRIPTS, capability, "providers"))) {
    const file = join(SCRIPTS, capability, "providers", provider, "index.mjs");
    if (!existsSync(file)) continue;
    const mod = await import(pathToFileURL(file).href);
    if (typeof mod.requirements !== "function") continue;
    let needs;
    try {
      if (Array.isArray(mod.meta?.presets) && typeof mod.configure === "function") mod.configure({ credential: null, options: {}, source: "default" });
      needs = await mod.requirements();
    } catch {
      continue;
    }
    for (const s of needs?.secrets ?? []) {
      if (!s?.fill) continue;
      declaring.push(`${capability}/${provider}`);
      const lines = Array.isArray(s.rights) ? s.rights : [];
      const missing = lines.filter((l) => !s.fill.keys?.[l]);
      const extra = Object.keys(s.fill.keys ?? {}).filter((l) => !lines.includes(l));
      const level = lines.filter((l) => s.fill.keys?.[l] && LEVEL[l.split(" · ").pop()] !== s.fill.keys[l].type);
      check(`${capability}/${provider} : une clé par ligne, aucune de trop, chacune à son niveau`, !missing.length && !extra.length && !level.length, `manque ${missing.join(" | ")} ; en trop ${extra.join(" | ")} ; niveau ${level.join(" | ")}`);
    }
  }
}
check("au moins un module décrit la page de sa clé", declaring.length > 0);

console.log("\n── account-keys.mjs, sur des modules d'essai ──");
const work = mkdtempSync(join(tmpdir(), "hv-fill-"));
try {
  const fill = (keys, extra = {}) => ({ page: "https://keys.example/new", list: "keys", params: { scope: "*" }, name: "name", keys, ...extra });
  const A = { "Zone · A · Edit": { key: "a", type: "edit" }, "Zone · B · Read": { key: "b", type: "read" } };
  const C = { "Account · C · Edit": { key: "c", type: "edit" } };
  let n = 0;
  /** One case in a folder of its own: a module is imported once, so a case never rewrites one. */
  const run = async (dnsFill, storageFill, decls = []) => {
    n += 1;
    const root = join(work, `cas-${n}`, "scripts");
    const mod = (cap, rights, f) => {
      const dir = join(root, cap, "providers", "essai");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "index.mjs"), `export const meta = { provider: "essai", displayName: "Essai" };\nexport function requirements() { return { secrets: [{ item: "ESSAI", field: "token", rights: ${JSON.stringify(rights)}, page: "https://keys.example/", ${f ? `fill: ${JSON.stringify(f)}, ` : ""}procedure: "x#y" }] }; }\n`);
    };
    mod("dns", ["Zone · A · Edit", "Zone · B · Read"], dnsFill);
    mod("storage", ["Account · C · Edit"], storageFill);
    return (await accountKeys({ projectDir: null, capabilities: ["dns", "storage"], scriptsRoot: root, env: { HYPERVIBE_STACK_DNS: "essai", HYPERVIBE_STACK_STORAGE: "essai" }, home: work, declarations: decls, name: "Mon essai" })).keys[0];
  };
  let k = await run(fill(A), fill(C));
  const d = k?.prefilled ? decode(k.prefilled, "keys") : null;
  const want = [{ key: "a", type: "edit" }, { key: "b", type: "read" }, { key: "c", type: "edit" }];
  check("deux modules qui décrivent la même page : une page, toutes les lignes, dans l'ordre de la clé", !!d && JSON.stringify(d.keys) === JSON.stringify(want), `${JSON.stringify(d?.keys)} / ${JSON.stringify(k?.rights)}`);
  check("... avec ses réglages fixes et le nom demandé, sans « + » pour une espace", d?.u.searchParams.get("scope") === "*" && d?.u.searchParams.get("name") === "Mon essai" && !k.prefilled.includes("+"));
  check("... et rien qui manque", Array.isArray(k?.unprefilled) && k.unprefilled.length === 0);
  k = await run(fill(A), fill(C), [{ item: "ESSAI", field: "token", rights: ["Account · D · Read"], for: "un compagnon", fillKeys: { "Account · D · Read": { key: "d", type: "read" } } }]);
  check("une déclaration hors module ajoute sa ligne à la page", !!k?.prefilled && decode(k.prefilled, "keys").keys.some((x) => x.key === "d"));
  k = await run(fill(A), fill(C), [{ item: "ESSAI", field: "token", rights: ["Account · E · Read"], for: "un compagnon sans clé" }]);
  check("une seule ligne sans clé : aucune page, et la ligne nommée (jamais une page qui la perdrait en silence)", k?.prefilled === null && JSON.stringify(k.unprefilled) === JSON.stringify(["Account · E · Read"]));
  k = await run(fill(A), fill(C, { page: "https://ailleurs.example/new" }));
  check("deux modules qui décrivent deux pages différentes : aucune page", k?.prefilled === null);
  k = await run(fill(A), null);
  check("un module qui ne dit pas sa clé sur la page : aucune page, sa ligne nommée", k?.prefilled === null && k.unprefilled.includes("Account · C · Edit"));
  k = await run(fill(A), fill({ ...C, "Zone · A · Edit": { key: "autre", type: "edit" } }));
  check("deux modules qui donnent deux clés à la même ligne : aucune page", k?.prefilled === null);
  k = await run(null, null);
  check("aucun module ne décrit de page : ni page ni manque (la recette à la main, comme avant)", !!k && !("prefilled" in k) && !("unprefilled" in k));
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log("\n── La pile de ce harnais, par défaut ──");
const cli = spawnSync(process.execPath, [join(SCRIPTS, "stack", "account-keys.mjs"), "--no-project", "--for", "dns,storage,clock", "--name", "Claude Code"], { encoding: "utf8", env: { ...process.env, HYPERVIBE_STACK_HOME: mkdtempSync(join(tmpdir(), "hv-fill-home-")) } });
const out = cli.status === 0 ? JSON.parse(cli.stdout) : null;
for (const key of out?.keys ?? []) {
  if (!("prefilled" in key)) continue;
  const d = key.prefilled ? decode(key.prefilled) : null;
  check(`${key.item} : la page est composée pour toutes ses lignes`, d && d.keys.length === key.rights.length && key.unprefilled.length === 0, JSON.stringify(key.unprefilled));
  check(`${key.item} : ... chaque ligne une fois, sous le nom demandé`, d && new Set(d.keys.map((x) => `${x.key}/${x.type}`)).size === key.rights.length && d.u.searchParams.get("name") === "Claude Code");
}
check("la ligne de commande répond, --name compris", cli.status === 0, cli.stderr.slice(0, 200));

console.log("\n── /start-hypervibe-code ──");
const start = startText(ROOT);
if (start.includes("account-keys.mjs")) {
  check("/start-hypervibe-code ouvre la page préremplie quand la clé en a une", /open-url\.mjs" "<prefilled>"/.test(start) && /--name "/.test(start));
  check("... après la connexion de la personne (le fournisseur perd le préremplissage à la connexion)", /signs in BEFORE the page opens/.test(start));
  check("... garde la recette à la main pour repli, et la dit quand rien n'est composé", /recipe by hand/.test(start) && /No `prefilled`/.test(start));
  check("... et dit la capture d'écran à envoyer", (start.match(/take a screenshot and paste it here/g) ?? []).length >= 2);
  // The provider's page groups the lines in blocks, one per scope (Cloudflare since 13/11/2026):
  // the message by hand makes one block per group of `rights`, never one line after another.
  check("... et la recette à la main fait un bloc par groupe de lignes, chacun avec sa portée", /\*\*Its lines\*\*, one block per group/.test(start) && /the button that starts its block/.test(start) && /the button that starts the next block/.test(start) && !/the button that adds a line/.test(start));
}

console.log(`\n${checks - failures}/${checks} checks`);
process.exitCode = failures ? 1 : 0;
