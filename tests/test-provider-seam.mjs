#!/usr/bin/env node
// test-provider-seam.mjs - The ratchet of the seam.
//
// The harness is being reorganised so that a provider (a vault, a host, a
// database...) lives in ONE module behind a contract, and nowhere else
// (docs/conception-stack-modulaire.md in the platform repository). What makes
// that last is not the refactoring, it is this recette: it counts how often
// each provider is named OUTSIDE the places where naming it is allowed, and
// the count can only go down.
//
//   open    the count must not exceed the recorded baseline. A new skill that
//           hardcodes a provider, a script that starts calling its CLI: the
//           release fails, and says where.
//   sealed  the count must be zero. Set once a capability is fully behind its
//           contract: from then on the provider's name is only legitimate in
//           its module, and in the exceptions listed WITH THEIR REASON.
//
// What is scanned is what Claude executes or writes into a project: the
// SKILL.md files, the scripts, the templates. Not the user documentation
// (it may name today's stack), not the recettes, and not hooks/: the guardrail
// stays a hand-written function that names the commands it watches.
//
//   node tests/test-provider-seam.mjs            check against the baseline
//   node tests/test-provider-seam.mjs --update   record lower counts (never higher)
//   node tests/test-provider-seam.mjs --report   per-file counts, to plan a lot

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE = join(ROOT, "tests", "provider-seam.baseline.json");

/** The words that betray a provider, and the folders where they belong. */
const PROVIDERS = {
  bitwarden: { words: /bitwarden|vaultwarden|\bbw\b/gi, zones: ["scripts/vault/providers/bitwarden/"] },
  // Born behind the seam, so sealed from its first day. Its CLI is called `op`, far too
  // common a fragment to look for: the brand, its references and its variables are enough.
  onepassword: { words: /1password|onepassword|\bop:\/\/|\bOP_(?:SESSION|ACCOUNT|SERVICE_ACCOUNT|CONNECT|BIOMETRIC)[A-Z_]*/gi, zones: ["scripts/vault/providers/onepassword/"] },
  vercel: { words: /vercel/gi, zones: ["scripts/host/providers/vercel/"] },
  neon: { words: /\bneon\b|neondatabase|neonctl/gi, zones: ["scripts/db/providers/neon/"] },
  cloudflare: {
    words: /cloudflare|wrangler|\bR2\b|workers\.dev/gi,
    zones: ["scripts/storage/providers/r2/", "scripts/clock/providers/cloudflare-worker/", "scripts/dns/providers/cloudflare/"],
  },
  // The presets of the S3 storage module, born behind the seam. Scaleway is sealed from its
  // first day; OVH also sells domain names: its registrar's module is its other place (lot 8).
  // Scaleway's sending (26/11/2026) is a module of the email capability: its folder is Scaleway's too.
  scaleway: { words: /scaleway|scw\.cloud/gi, zones: ["scripts/storage/providers/s3/", "scripts/db/providers/postgres/", "scripts/host/providers/scaleway/", "scripts/clock/providers/scaleway-jobs/", "scripts/process/providers/scaleway/", "scripts/ai/providers/scaleway/", "scripts/email/providers/scaleway-tem/"] },
  // The AI capability's first provider (22/11/2026, the European agent, lot A): counted from its
  // first day, open with the counts of that day. What names it outside its module then: its
  // catalogue and key scripts (scripts/ai/openrouter.mjs, ai-setup.mjs, which the organisation's
  // harnesses run as they are), the AI skills and the bricks a project's code is written from.
  openrouter: { words: /openrouter|sk-or-v1/gi, zones: ["scripts/ai/providers/openrouter/"] },
  // The second provider of the database, born behind the seam (lot 4, point 4): sealed from its first day.
  supabase: { words: /supabase|\bsbp_/gi, zones: ["scripts/db/providers/supabase/"] },
  ovh: { words: /ovhcloud|\bovh\b/gi, zones: ["scripts/storage/providers/s3/", "scripts/registrar/providers/ovh/"] },
  // The registrars the domain skills drive (lot 8, step 1): counted from the opening of the lot,
  // open with their counts of that day, sealed at its end once each lives in its module
  // (scripts/registrar/providers/<name>/).
  lws: { words: /\blws\b/gi, zones: ["scripts/registrar/providers/lws/"] },
  hostinger: { words: /hostinger/gi, zones: ["scripts/registrar/providers/hostinger/"] },
  gandi: { words: /gandi/gi, zones: ["scripts/registrar/providers/gandi/"] },
  porkbun: { words: /porkbun/gi, zones: ["scripts/registrar/providers/porkbun/"] },
  namecheap: { words: /namecheap/gi, zones: ["scripts/registrar/providers/namecheap/"] },
  godaddy: { words: /godaddy/gi, zones: ["scripts/registrar/providers/godaddy/"] },
  ionos: { words: /ionos/gi, zones: ["scripts/registrar/providers/ionos/"] },
  infomaniak: { words: /infomaniak/gi, zones: ["scripts/registrar/providers/infomaniak/"] },
  squarespace: { words: /squarespace/gi, zones: ["scripts/registrar/providers/squarespace/"] },
  // The forge's first provider, sealed on 13/10/2026 (lot 7, step 7c). What still names it outside
  // its module is an identity provider, a download, the harness's own repository, a public
  // reference or the resolver's fallback: each file excused by the baseline, with its reason.
  // Its command line's own variables too (`GH_TOKEN`, a stand-in `HYPERVIBE_GH_BIN`), which `\bgh\b`
  // never saw: `_` joins words (R7, revue finale 7.14).
  github: { words: /[Gg][Ii][Tt][Hh][Uu][Bb]|\b[Gg][Hh]\b|\b[Gg][Hh][Aa]\b|(?<![A-Za-z0-9])GH_[A-Z]|_GH_/g, zones: ["scripts/forge/providers/github/"] },
  // The forge's second provider (lot 7, decision of 06/10/2026), born behind the seam: sealed from
  // its first day. Its command line is `glab`.
  gitlab: { words: /gitlab|\bglab\b/gi, zones: ["scripts/forge/providers/gitlab/"] },
  // The forge's third provider (step F1, 07/11/2026), born behind the seam like the second: sealed
  // from its first day. It has no command line: its name is the only word.
  forgejo: { words: /forgejo/gi, zones: ["scripts/forge/providers/forgejo/"] },
  // The processes' provider of today (lot 6 bis): open from its first count, sealed on 06/10/2026
  // (step 6) once the processes were behind their contract. "render" is also a verb: only the
  // brand (capitalised), its domains, its description file, its variables, and the harness's own
  // names for it.
  render: { words: /\bRender\b|render\.com|onrender|render\.yaml|RENDER_[A-Z_]+|render-service|_setup-render|_create-render-worker|scripts\/render\//g, zones: ["scripts/process/providers/render/"] },
  brevo: { words: /brevo/gi, zones: ["scripts/email/providers/brevo/"] },
  // "resend" is also a verb: only the brand, its domain, its variables, its package.
  resend: { words: /\bResend\b|resend\.com|RESEND_[A-Z_]+|["'`]resend["'`]/g, zones: ["scripts/email/providers/resend/"] },
  // Not a provider: a CAPABILITY, sealed like one (lot 6, step 7). A provider that serves
  // several capabilities cannot be sealed while some of them are not sewn yet. What can be is
  // the clock itself: outside its own folder, nothing says WHICH clock runs. These are the words
  // of today's clock: its worker, the folder its code lived in, a script that left with one of
  // its variants, its administration key, the domain its address lives on.
  clock: { words: /hypervibe-jobs|shared-worker|setup-cron-worker|HYPERVIBE_JOBS|workers\.dev/g, zones: ["scripts/clock/"] },
};

/** What is sealed stays sealed. The baseline records it (`sealed`), but a hand that removed a
 *  name there would go unseen for as long as nothing names that provider: with a count of zero,
 *  "open" and "sealed" judge the same. The seals reached are therefore written here too. */
// The senders, sealed on 18/10/2026 (lot 8, step 8g): their rules for a project in its rule block, read
// in their modules, and the runtime code that cannot import them excused with its reason.
// Cloudflare, sealed on 19/10/2026 (lot 8, step 8i): the last of its words outside its three modules,
// the zone host's entry in the privacy registry, is worded by its module and written while its
// routing carries the domain's mail (decision C20); what remains is excused with its reason.
const SEALED = ["bitwarden", "onepassword", "scaleway", "neon", "supabase", "vercel", "clock", "render", "gitlab", "forgejo", "github", "gandi", "godaddy", "hostinger", "infomaniak", "ionos", "lws", "namecheap", "ovh", "porkbun", "squarespace", "brevo", "resend", "cloudflare"];

const AREAS = {
  // Every text of a skill an agent reads, its variants for another host included (S40).
  skills: (rel) => /^skills\/[^/]+\/SKILL(?:\.[a-z]+)?\.md$/.test(rel),
  // Scripts in every language the harness ships, shell and PowerShell too (S40), never a recette: one
  // kept beside its code (a *.test.mjs) is a recette all the same. And the sheets under scripts/ that
  // no module owns (scripts/db/EXPORT.md, a procedure Claude reads; a capability's README): until R7
  // the ratchet read code alone there, and one of them named a provider unseen (revue finale 7.14).
  // A module's own sheet (its SETUP.md) is the module's.
  scripts: (rel) =>
    (/^scripts\/.+\.(mjs|js|sh|ps1)$/.test(rel) || (/^scripts\/.+\.md$/.test(rel) && !/^scripts\/[^/]+\/providers\//.test(rel))) &&
    !rel.startsWith("tests/") &&
    !/\.test\.(mjs|js)$/.test(rel),
  templates: (rel) => rel.startsWith("templates/"),
};

function walk(root) {
  const out = [];
  const visit = (dir, prefix) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === ".git") continue;
      const full = join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      if (statSync(full).isDirectory()) visit(full, rel);
      else out.push(rel);
    }
  };
  visit(root, "");
  return out;
}

/** Per provider and area: the total, and the files that carry it. */
function countMentions(root, exceptions = []) {
  const counts = {};
  for (const name of Object.keys(PROVIDERS)) counts[name] = Object.fromEntries(Object.keys(AREAS).map((a) => [a, { total: 0, files: {} }]));
  const excused = new Set(exceptions.map((e) => `${e.provider}:${e.path}`));
  for (const rel of walk(root)) {
    const area = Object.keys(AREAS).find((a) => AREAS[a](rel));
    if (!area) continue;
    let text = null;
    for (const [name, { words, zones }] of Object.entries(PROVIDERS)) {
      if (zones.some((z) => rel.startsWith(z)) || excused.has(`${name}:${rel}`)) continue;
      text ??= readFileSync(join(root, rel), "utf8");
      const n = (text.match(words) ?? []).length;
      if (!n) continue;
      counts[name][area].total += n;
      counts[name][area].files[rel] = n;
    }
  }
  return counts;
}

/** The module folders that no provider's zone covers and that are not declared neutral: a module
 *  added without its words and its zone in PROVIDERS would never be counted, nor sealed (R7, revue
 *  finale 7.14). The clock's own zone is a capability's, not a provider's: it covers no module. */
const NEUTRAL_MODULES = {
  "scripts/clock/providers/forge/": "the clock the forge's own scheduler runs: it names no provider, it calls the forge's facade",
  "scripts/dns/providers/registrar/": "the dns module of a stack without a zone host (20/11/2026): it is no provider's, it has each domain's registrar read and write the zone it already serves",
};
function undeclaredModules(root) {
  const zones = Object.entries(PROVIDERS).filter(([name]) => name !== "clock").flatMap(([, p]) => p.zones);
  const scripts = join(root, "scripts");
  const out = [];
  if (!existsSync(scripts)) return out;
  for (const capability of readdirSync(scripts).sort()) {
    const providers = join(scripts, capability, "providers");
    if (!existsSync(providers) || !statSync(providers).isDirectory()) continue;
    for (const name of readdirSync(providers).sort()) {
      if (!statSync(join(providers, name)).isDirectory()) continue;
      const rel = `scripts/${capability}/providers/${name}/`;
      if (!zones.some((z) => rel.startsWith(z)) && !NEUTRAL_MODULES[rel]) out.push(rel);
    }
  }
  return out;
}

/** The exceptions that serve no more: a file gone, or one that names its provider no more (lot 8,
 *  step 7d). An exception that outlives its reason would excuse a future mention for free.
 *
 *  An exception marked `authorOnly` is about a file that never ships: `.harnessignore` keeps it with
 *  the author. That sheet does not ship either, so its presence tells the two trees apart. In the
 *  author's, the file must be there and the sheet must keep it; in the published one, it must be gone. */
function staleExceptions(root, exceptions = []) {
  const sheet = join(root, ".harnessignore");
  const kept = existsSync(sheet)
    ? readFileSync(sheet, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
    : null;
  return exceptions.filter((e) => {
    const file = join(root, e.path ?? "");
    if (e.authorOnly && e.path) {
      if (!kept) return existsSync(file);
      if (!kept.some((k) => (k.endsWith("/") ? e.path.startsWith(k) : e.path === k))) return true;
    }
    const words = PROVIDERS[e.provider]?.words;
    if (!words || !e.path || !existsSync(file)) return true;
    return (readFileSync(file, "utf8").match(words) ?? []).length === 0;
  });
}

/** The verdicts: [] when the seam holds. */
function judge(counts, baseline) {
  const verdicts = [];
  for (const [name, areas] of Object.entries(counts)) {
    for (const [area, { total, files }] of Object.entries(areas)) {
      const worst = Object.entries(files).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([f, n]) => `${f} (${n})`).join(", ");
      if ((baseline.sealed ?? []).includes(name)) {
        if (total > 0) verdicts.push(`${name} is sealed, yet named ${total} time(s) in ${area}: ${worst}`);
        continue;
      }
      const allowed = baseline.counts?.[name]?.[area];
      if (allowed === undefined) verdicts.push(`${name}/${area} has no baseline: run with --update`);
      else if (total > allowed) verdicts.push(`${name} is named ${total} time(s) in ${area}, the baseline allows ${allowed}. Most named: ${worst}`);
    }
  }
  for (const e of baseline.exceptions ?? []) {
    if (!e.reason || !e.path || !PROVIDERS[e.provider]) verdicts.push(`exception ${JSON.stringify(e)} needs a provider, a path and a reason`);
  }
  return verdicts;
}

const totalsOf = (counts) =>
  Object.fromEntries(Object.entries(counts).map(([name, areas]) => [name, Object.fromEntries(Object.entries(areas).map(([a, v]) => [a, v.total]))]));

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

// ── The recette checks itself first, in both directions ──────────────
{
  const dir = mkdtempSync(join(tmpdir(), "hv-seam-"));
  const put = (rel, text) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  };
  try {
    put("skills/a/SKILL.md", "Deploy on Vercel with the vercel CLI.");
    put("skills/a/DOC.md", "Vercel Vercel Vercel (user documentation, not scanned)");
    put("scripts/x.mjs", "spawnSync('bw', ['get'])");
    put("scripts/vault/providers/bitwarden/index.mjs", "bitwarden bw bw (its own module)");
    put("tests/t.mjs", "vercel bw (a recette, not scanned)");
    put("hooks/rules.mjs", "vercel wrangler (the guardrail, not scanned)");
    put("templates/mail.ts", "Please resend the invitation through Resend.");
    put("scripts/y.mjs", "the worker named hypervibe-jobs, and its key HYPERVIBE_JOBS_ADMIN_TOKEN");
    put("scripts/clock/runtime/worker.js", "hypervibe-jobs (the clock's own folder)");
    put("scripts/clock/providers/one/index.mjs", "hypervibe-jobs (a module of the clock)");
    put("skills/b/SKILL.md", "Then deployed by a GHA workflow.");
    put("scripts/setup.sh", "the scaleway command line");
    put("scripts/setup.ps1", "the scaleway command line, on Windows");
    put("scripts/clock/runtime/worker.test.mjs", "brevo brevo (a recette beside its code)");
    put("skills/a/SKILL.codex.md", "Run it on Render.");
    put("scripts/db/EXPORT.md", "Where the free plan allows two active projects at Supabase.");
    put("scripts/db/providers/neon/SETUP.md", "Neon, unlike Supabase (a module's own sheet).");
    put("scripts/manifest/from-repo.mjs", "// the module's stand-in for its command line (HYPERVIBE_GH_BIN)");
    put("scripts/host/providers/nouveau/index.mjs", "a module of a provider nobody declared");
    put("scripts/clock/providers/forge/index.mjs", "the clock of the forge's scheduler, declared neutral");
    const c = countMentions(dir);
    check("counts what a skill names", c.vercel.skills.total === 2);
    check("counts what a script calls", c.bitwarden.scripts.total === 1);
    check("a module may name its own provider", !("scripts/vault/providers/bitwarden/index.mjs" in c.bitwarden.scripts.files));
    check("documentation, recettes and hooks are not scanned", c.vercel.scripts.total === 0 && c.cloudflare.scripts.total === 0);
    check("the verb 'resend' is not the brand", c.resend.templates.total === 1);
    check("the acronym of GitHub's automations names GitHub too (C31)", c.github.skills.files["skills/b/SKILL.md"] === 1);
    check("a shell or a PowerShell script is a script too (S40)", c.scaleway.scripts.files["scripts/setup.sh"] === 1 && c.scaleway.scripts.files["scripts/setup.ps1"] === 1);
    check("... and a recette kept beside its code is not (S40)", !("scripts/clock/runtime/worker.test.mjs" in c.brevo.scripts.files));
    check("a skill's variant for another host is read like the skill (S40)", c.render.skills.files["skills/a/SKILL.codex.md"] === 1);
    check("a sheet under scripts/ that no module owns is read (R7)", c.supabase.scripts.files["scripts/db/EXPORT.md"] === 1);
    check("... and a module's own sheet is the module's (R7)", !("scripts/db/providers/neon/SETUP.md" in c.supabase.scripts.files));
    check("a variable of GitHub's command line names GitHub too (R7)", c.github.scripts.files["scripts/manifest/from-repo.mjs"] === 1);
    check("a module folder no provider declares is said; a declared one, and one declared neutral, are not (R7)", undeclaredModules(dir).join(",") === "scripts/clock/providers/one/,scripts/host/providers/nouveau/", undeclaredModules(dir).join(","));
    check("the words of today's clock are counted outside the clock's folder", c.clock.scripts.total === 2 && c.clock.scripts.files["scripts/y.mjs"] === 2);
    check("... and nowhere inside it: its code and its modules may say which clock they are", !Object.keys(c.clock.scripts.files).some((f) => f.startsWith("scripts/clock/")));
    check("a sealed capability with one mention left: fails, naming the file", judge(c, { counts: totalsOf(c), sealed: ["clock"] }).some((v) => /clock is sealed/.test(v) && /scripts\/y\.mjs/.test(v)));
    const same = { counts: totalsOf(c) };
    check("equal to the baseline: passes", judge(c, same).length === 0, judge(c, same).join(" | "));
    const lower = { counts: { ...totalsOf(c), vercel: { ...totalsOf(c).vercel, skills: 1 } } };
    check("above the baseline: fails, naming the provider, the area and the file", judge(c, lower).some((v) => /vercel/.test(v) && /skills/.test(v) && /skills\/a\/SKILL\.md/.test(v)));
    const higher = { counts: { ...totalsOf(c), vercel: { ...totalsOf(c).vercel, skills: 9 } } };
    check("below the baseline: passes", judge(c, higher).length === 0);
    check("sealed with one mention left: fails", judge(c, { ...same, sealed: ["bitwarden"] }).some((v) => /sealed/.test(v) && /scripts\/x\.mjs/.test(v)));
    const excused = { ...same, sealed: ["bitwarden"], exceptions: [{ provider: "bitwarden", path: "scripts/x.mjs", reason: "fixture" }] };
    check("sealed with its exception listed: passes", judge(countMentions(dir, excused.exceptions), excused).length === 0);
    check("an exception without a reason is refused", judge(c, { ...same, exceptions: [{ provider: "bitwarden", path: "scripts/x.mjs" }] }).some((v) => /reason/.test(v)));
    check("a provider with no baseline is reported", judge(c, { counts: {} }).length > 0);
    check("an exception whose file names its provider no more, or is gone, is said (7d)", staleExceptions(dir, [{ provider: "bitwarden", path: "scripts/y.mjs", reason: "fixture" }, { provider: "bitwarden", path: "scripts/gone.mjs", reason: "fixture" }]).length === 2 && staleExceptions(dir, excused.exceptions).length === 0);
    {
      const mine = [{ provider: "bitwarden", path: "scripts/x.mjs", reason: "fixture", authorOnly: true }];
      const gone = [{ provider: "bitwarden", path: "scripts/gone.mjs", reason: "fixture", authorOnly: true }];
      const published = staleExceptions(dir, gone).length === 0 && staleExceptions(dir, mine).length === 1;
      writeFileSync(join(dir, ".harnessignore"), "# kept\nscripts/x.mjs\nscripts/gone.mjs\n");
      const author = staleExceptions(dir, mine).length === 0 && staleExceptions(dir, gone).length === 1;
      writeFileSync(join(dir, ".harnessignore"), "# kept\nscripts/other/\n");
      const unkept = staleExceptions(dir, mine).length === 1;
      rmSync(join(dir, ".harnessignore"));
      check("an exception about a file that stays with the author: gone from the published tree, there and kept by .harnessignore in the author's", published && author && unkept, `published ${published}, author ${author}, unkept ${unkept}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── Then this harness ────────────────────────────────────────────────
const args = process.argv.slice(2);
const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")) : null;
const counts = countMentions(ROOT, baseline?.exceptions ?? []);

if (args.includes("--report")) {
  for (const [name, areas] of Object.entries(counts)) {
    for (const [area, { total, files }] of Object.entries(areas)) {
      if (!total) continue;
      console.log(`\n${name} / ${area}: ${total}`);
      for (const [f, n] of Object.entries(files).sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(4)} ${f}`);
    }
  }
  process.exit(0);
}

if (args.includes("--update")) {
  const next = totalsOf(counts);
  const rises = [];
  for (const [name, areas] of Object.entries(next)) {
    for (const [area, total] of Object.entries(areas)) {
      const before = baseline?.counts?.[name]?.[area];
      if (before !== undefined && total > before) rises.push(`${name}/${area}: ${before} -> ${total}`);
    }
  }
  if (rises.length && !args.includes("--force")) {
    console.error(`Refused: a ratchet does not go up.\n  ${rises.join("\n  ")}`);
    process.exit(1);
  }
  const written = {
    note: "Provider mentions outside their modules. Lowered by --update, never raised. See test-provider-seam.mjs.",
    sealed: baseline?.sealed ?? [],
    exceptions: baseline?.exceptions ?? [],
    counts: next,
  };
  writeFileSync(BASELINE, `${JSON.stringify(written, null, 2)}\n`);
  console.log(`Baseline written: ${BASELINE}`);
  process.exit(0);
}

if (!baseline) {
  check("a baseline exists (tests/provider-seam.baseline.json)", false, "run with --update once");
} else {
  const verdicts = judge(counts, baseline);
  check("no provider is named more than the baseline allows", verdicts.length === 0, verdicts.join(" | "));
  const unsealed = SEALED.filter((name) => !(baseline.sealed ?? []).includes(name));
  check("what was sealed stays sealed", unsealed.length === 0, unsealed.join(", "));
  // The gel of lot 8 (20/10/2026, step 8k): the zone host, the two senders and the ten registrars
  // are sealed for good, like the providers of the contracts frozen before them.
  const LOT8 = ["cloudflare", "brevo", "resend", "gandi", "godaddy", "hostinger", "infomaniak", "ionos", "lws", "namecheap", "ovh", "porkbun", "squarespace"];
  const loose = LOT8.filter((name) => !SEALED.includes(name) || !(baseline.sealed ?? []).includes(name));
  check("the providers of lot 8 are sealed for good: the zone host, the two senders, the ten registrars (8k)", loose.length === 0, loose.join(", "));
  const undeclared = undeclaredModules(ROOT);
  check("each module folder is a provider's zone, or declared neutral with its reason (R7)", undeclared.length === 0, undeclared.join(", "));
  const stale = staleExceptions(ROOT, baseline.exceptions ?? []);
  check("each exception still serves: its file names its provider (a stale one would excuse a mention for free)", stale.length === 0, stale.map((e) => `${e.provider}: ${e.path}`).join(", "));
  const slack = [];
  for (const [name, areas] of Object.entries(totalsOf(counts))) {
    for (const [area, total] of Object.entries(areas)) {
      const allowed = baseline.counts?.[name]?.[area];
      if (allowed !== undefined && total < allowed) slack.push(`${name}/${area} ${allowed} -> ${total}`);
    }
  }
  if (slack.length) console.log(`     the baseline can be lowered (--update): ${slack.join(", ")}`);
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures) process.exit(1);
