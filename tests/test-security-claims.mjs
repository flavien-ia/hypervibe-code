#!/usr/bin/env node
// test-security-claims.mjs - SECURITY.md makes promises. This checks they hold.
//
// A security page is a claim about the code, and a claim nobody verifies rots
// silently: the day someone adds a `package.json` to the plugin, the sentence
// "no package.json, so no dependencies and no install script" becomes false and
// nothing says so. Worse than having no page at all, because people acted on it.
//
// So each factual claim of SECURITY.md is asserted here, and this suite runs
// before every release. When a claim legitimately changes, the fix is to change
// BOTH the page and the assertion, in the same commit.
//
//   node tests/test-security-claims.mjs

import { readFileSync, existsSync, readdirSync, statSync, mkdtempSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

const lire = (p) => readFileSync(join(ROOT, p), "utf8");
const securite = lire("SECURITY.md");

/** Tous les fichiers du plugin, hors dossiers de travail. */
function fichiers(dir = ROOT, acc = []) {
  for (const nom of readdirSync(dir)) {
    if (nom === ".git" || nom === "node_modules") continue;
    const p = join(dir, nom);
    if (statSync(p).isDirectory()) fichiers(p, acc);
    else acc.push(p);
  }
  return acc;
}
const tous = fichiers();

// ── « Text only, and that is enforced at publication » ───────────────
{
  // Le controle de publication vit sur la plateforme ; ce qui se verifie ici,
  // c'est la moitie qui depend du plugin : aucun fichier binaire livre.
  const binaires = tous.filter((p) => {
    const buf = readFileSync(p);
    if (buf.includes(0)) return true; // octet nul = binaire
    // Aller-retour UTF-8 : si decoder puis re-encoder ne redonne pas les memes
    // octets, le fichier n'est pas du texte valide. Chercher le caractere de
    // remplacement dans le contenu, en revanche, ferait echouer ce fichier-ci
    // des qu'il le mentionne : c'est arrive du premier coup.
    return Buffer.compare(Buffer.from(buf.toString("utf8"), "utf8"), buf) !== 0;
  });
  check(
    "aucun fichier binaire dans le plugin (le zip est 100 % texte)",
    binaires.length === 0,
    binaires.map((p) => relative(ROOT, p)).slice(0, 3).join(", "),
  );
}

// ── « No package.json, so no dependencies and no install script » ────
check(
  "aucun package.json a la racine du plugin",
  !existsSync(join(ROOT, "package.json")),
);
check(
  "aucun package.json nulle part dans le plugin (hors gabarits livres au projet)",
  tous.filter(
    (p) => p.endsWith("package.json") && !relative(ROOT, p).startsWith("templates"),
  ).length === 0,
);

// ── « What /start-hypervibe-code installs » ─────────────────────────────────────────
// Le plugin n'installe rien tout seul, mais /start-hypervibe-code installe beaucoup : Node,
// Git, pnpm, gitleaks, le CLI du coffre, et il touche au PATH et au git global.
// La tentation est d'ecrire « aucune dependance » et de s'arreter la : c'est
// vrai du plugin et faux de l'experience. Une page de securite qui laisse
// croire ca vaut moins que pas de page du tout, parce qu'on a agi dessus. Ces
// controles lient la section a la realite du code.
{
  // Les scripts qui vont chercher un binaire sur le reseau. La liste est
  // nommement connue : un quatrieme apparait, la page doit etre relue avant que
  // la recette repasse au vert.
  const CONNUS = [
    "scripts/setup-gitleaks-global.mjs", // gitleaks, depuis ses releases GitHub
    "scripts/vault/providers/bitwarden/install.mjs", // CLI du coffre, depuis la release officielle de son editeur
    "scripts/update/update-hypervibe.mjs", // le plugin lui-meme, verifie par empreinte
    "scripts/host/providers/scaleway/make-key.mjs", // la CLI de Scaleway (pile europeenne), verifiee par empreinte ecrite dans le script
  ];
  const telechargeurs = tous
    .filter((p) => {
      const rel = relative(ROOT, p).replace(/\\/g, "/");
      if (!/\.(mjs|sh|ps1)$/.test(rel)) return false;
      if (rel.startsWith("tests/") || rel.startsWith("templates/")) return false;
      const s = readFileSync(p, "utf8");
      return /https:\/\/[^\s"'`]*(releases|\/download|install\.sh|\.msixbundle)/.test(s);
    })
    .map((p) => relative(ROOT, p).replace(/\\/g, "/"));
  const inattendus = telechargeurs.filter((p) => !CONNUS.includes(p));
  check(
    "aucun telechargement de binaire hors des scripts que la page documente",
    inattendus.length === 0,
    inattendus.join(", "),
  );

  const section = /##\s+What `\/start-hypervibe-code` installs\n([\s\S]*?)(?=\n## )/.exec(securite)?.[1] ?? "";
  check("SECURITY.md dit ce que /start-hypervibe-code installe", section.length > 400);
  for (const attendu of ["gitleaks", "Bitwarden", "Node.js", "PATH", "core.hooksPath"]) {
    check(`cette section nomme ${attendu}`, section.includes(attendu), `${section.length} car.`);
  }
  check(
    "la section distingue ce qui s'installe sans demander de ce qui attend un accord",
    /without asking/.test(section) && /after you agree/.test(section),
  );
  // La formule exacte qui etait fausse : le plugin ne se sert PAS seulement
  // d'outils deja presents, il les installe.
  check(
    "la page ne pretend plus se servir uniquement d'outils deja presents",
    !/CLIs you already have/.test(securite),
  );
}

// ── « Each skill declares the tools it may use » ─────────────────────
{
  const skills = readdirSync(join(ROOT, "skills")).filter((d) =>
    existsSync(join(ROOT, "skills", d, "SKILL.md")),
  );
  // Front-matter bien forme : c'est ce qui rend une skill lisible et auditable
  // avant de l'executer.
  const malForme = skills.filter((d) => {
    const s = lire(`skills/${d}/SKILL.md`);
    return !/^name:\s*\S/m.test(s) || !/^description:\s*\S/m.test(s);
  });
  check(
    `les ${skills.length} skills ont un front-matter nomme et decrit`,
    malForme.length === 0,
    malForme.slice(0, 3).join(", "),
  );
  const avec = skills.filter((d) => /^allowed-tools:/m.test(lire(`skills/${d}/SKILL.md`)));
  console.log(`     (dont ${avec.length} restreignent explicitement leurs outils)`);
}

// ── « The plugin never grants itself permissions » ───────────────────
{
  const coupables = tous.filter((p) => {
    if (!/\.(mjs|js|md)$/.test(p)) return false;
    // Ce fichier-ci parle forcement de settings.json : c'est son sujet.
    const rel = relative(ROOT, p).replace(/\\/g, "/");
    if (rel.startsWith("tests/")) return false;
    return /settings\.local\.json|\.claude\/settings\.json/.test(readFileSync(p, "utf8"));
  });
  check(
    "le plugin n'ecrit jamais dans settings.json (aucune permission auto-octroyee)",
    coupables.length === 0,
    coupables.map((p) => relative(ROOT, p)).slice(0, 3).join(", "),
  );
}

// ── « One MCP server, context7, over HTTP » ──────────────────────────
{
  const mcp = JSON.parse(lire(".mcp.json"));
  const noms = Object.keys(mcp.mcpServers ?? {});
  check("un seul serveur MCP declare", noms.length === 1, noms.join(", "));
  const s = mcp.mcpServers[noms[0]];
  check(
    "ce serveur est context7, en HTTP (rien d'installe localement)",
    noms[0] === "context7" && s.type === "http" && /^https:\/\//.test(s.url ?? ""),
    `${s.type} ${s.url}`,
  );
  check(
    "aucun serveur MCP ne lance de commande locale",
    !("command" in s) && !("args" in s),
  );
}

// ── « A PreToolUse hook refuses / asks » ─────────────────────────────
{
  const h = JSON.parse(lire("hooks/hooks.json"));
  const pre = h.hooks?.PreToolUse ?? [];
  check(
    "every PreToolUse guardrail has 30 s to answer: past that, Claude Code runs the command without it (Desktop bench of 29/10/2026, 16 to 24 s on a loaded machine)",
    pre.length >= 1 && pre.every((e) => (e.hooks ?? []).length >= 1 && e.hooks.every((x) => x.timeout === 30)),
    JSON.stringify(pre.map((e) => (e.hooks ?? []).map((x) => x.timeout))),
  );
  check("un hook PreToolUse est declare", pre.length >= 1);
  check(
    "il cible les quatre outils qui lancent une ligne de commande : Bash, Monitor, PowerShell et le terminal de l'application",
    pre.every((e) => e.matcher === "Bash|Monitor|PowerShell|mcp__terminal__run_in_terminal"),
    pre.map((e) => e.matcher).join(", "),
  );
  {
    const garde = lire("hooks/guard-bash.mjs");
    check(
      "guard-bash.mjs accepte les quatre outils : PowerShell lu comme PowerShell l'exécute, le terminal des deux façons",
      /\["Bash", "posix"\]/.test(garde) && /\["Monitor", "posix"\]/.test(garde) && /\["PowerShell", "powershell"\]/.test(garde) &&
        /\["mcp__terminal__run_in_terminal", "both"\]/.test(garde) &&
        /decidePowerShell\(command, decide, \{ posix: reading === "both" \}\)/.test(garde) &&
        /export function decidePowerShell\(/.test(lire("hooks/powershell.mjs")),
    );
    // Each document on its own (R7, revue finale 7.5): read together, SECURITY.md and the README let a
    // paragraph gone from one of them pass unseen (a mutation showed it). The Enterprise harnesses have no SECURITY.md.
    const readme = lire("README.md");
    const lisez = lire("README.fr.md");
    check(
      "la documentation dit les quatre outils et la lecture de PowerShell, dans SECURITY.md et dans chacun des deux README",
      (!securite || (/`PowerShell`/.test(securite) && /desktop app's\s+terminal/.test(securite) && /read the way PowerShell\s+runs it/.test(securite))) &&
        /`PowerShell`/.test(readme) && /desktop app's terminal/.test(readme) && /A PowerShell line is read the way PowerShell runs it/.test(readme) &&
        /powershell -Command "\.\.\."` and `cmd \/c "\.\.\."` launched from Bash/.test(readme) &&
        /`PowerShell`/.test(lisez) && /Une ligne PowerShell est lue comme PowerShell l'exécute/.test(lisez),
    );
  }
  // R7 (revue finale 7.15, 7.1, 7.9, M1) : les tableaux des README disent ce que le garde-fou fait, dans
  // les deux langues. Chaque hote d'API gere (MANAGED_API_HOSTS) est nomme dans la ligne des appels
  // d'API ; chaque verbe qui demande, sur les facades que le garde-fou classe lui-meme, est nomme dans la
  // ligne de sa facade ; chaque verbe de l'horloge soumis a une question est nomme dans ses lignes ; et
  // un harnais qui livre run-sql.mjs charge sa garde dans le garde-fou, et le dit.
  {
    const regles = await import(pathToFileURL(join(ROOT, "hooks/rules.mjs")).href);
    const NOMS = { "console.neon.tech": "Neon", "api.vercel.com": "Vercel", "api.cloudflare.com": "Cloudflare", "api.github.com": "GitHub", "gitlab.com": "GitLab", "api.render.com": "Render", "api.upstash.com": "Upstash", "api.stripe.com": "Stripe", "api.brevo.com": "Brevo", "api.resend.com": "Resend", "api.bitwarden.com": "Bitwarden", "api.bitwarden.eu": "Bitwarden", "www.googleapis.com": "Google", "api.scaleway.com": "Scaleway", "api.scaleway.ai": "Scaleway", "api.supabase.com": "Supabase" };
    const lignes = (f) => lire(f).split("\n").filter((l) => l.startsWith("| `"));
    const appels = (f) => lignes(f).find((l) => l.startsWith("| `curl -X DELETE`")) ?? "";
    const sansNom = regles.MANAGED_API_HOSTS.filter((h) => !NOMS[h]);
    const absents = ["README.md", "README.fr.md"].flatMap((f) => regles.MANAGED_API_HOSTS.filter((h) => NOMS[h] && !appels(f).includes(NOMS[h])).map((h) => `${NOMS[h]} (${f})`));
    check("README : la ligne des appels d'API nomme chaque hote que le garde-fou garde, dans les deux langues", sansNom.length === 0 && absents.length === 0, [...sansNom.map((h) => `${h} sans nom`), ...absents].join(", "));
    const nonDits = [];
    for (const g of Object.values(regles.GUARDED_FACADES ?? {})) {
      for (const f of ["README.md", "README.fr.md"]) {
        const rangs = lignes(f).filter((l) => (l.split("|")[1] ?? "").includes(g.facade)).join("\n");
        for (const verbe of new Set(g.asks.map((a) => a.split(" ")[0]))) if (!new RegExp(`[\`\\s]${verbe}[\`\\s]`).test(rangs)) nonDits.push(`${g.facade} ${verbe} (${f})`);
      }
    }
    check("README : chaque verbe qui demande, sur les facades que le garde-fou classe lui-meme, est nomme dans la ligne de sa facade, dans les deux langues", Object.keys(regles.GUARDED_FACADES ?? {}).length >= 6 && nonDits.length === 0, nonDits.join(", "));
    const horloge = (f) => lignes(f).filter((l) => l.startsWith("| `clock/clock.mjs")).join("\n");
    const muets = [...regles.CLOCK_CHANGES].flatMap((v) => ["README.md", "README.fr.md"].filter((f) => !new RegExp(`[\`\\s]${v}[\`\\s]`).test(horloge(f))).map((f) => `${v} (${f})`));
    check("README : chaque verbe de l'horloge soumis a une question est nomme dans son tableau, dans les deux langues", muets.length === 0, muets.join(", "));
    if (existsSync(join(ROOT, "scripts", "db", "run-sql.mjs"))) {
      const r = lire("hooks/rules.mjs");
      check(
        "un harnais qui livre run-sql.mjs charge sa garde dans le garde-fou (regle 6), et ses README le disent",
        /await import\("\.\.\/scripts\/db\/sql-guard\.mjs"\)/.test(r) && /statementsDestructrices\(sqlOf\(seg\)\)/.test(r) &&
          lignes("README.md").some((l) => l.startsWith("| `run-sql.mjs` with `DROP`")) && lignes("README.fr.md").some((l) => l.startsWith("| `run-sql.mjs` avec `DROP`")),
      );
    }
  }
  // R7 (revue finale 7.13) : la garde des recettes refuse l'outil de chaque coffre livre, `op` (1Password,
  // trouve par chemin absolu) comme `bw`, lances pour de vrai sous elle dans un processus a part, qui
  // ecrit dans son propre journal (celui de la suite n'en saura rien) ; et run-all donne a chaque suite
  // un dossier a elle pour le manifeste de pile de la machine.
  {
    const { mkdtempSync: dossierJetable, writeFileSync: ecrire, readFileSync: relire, rmSync: retirer, existsSync: existe } = await import("node:fs");
    const ici = dossierJetable(join(tmpdir(), "hv-garde-coffres-"));
    const essai = join(ici, "essai.mjs");
    const journal = join(ici, "garde.log");
    ecrire(
      essai,
      [
        'import { spawnSync } from "node:child_process";',
        'const r = ["op", "C:/Program Files/1Password CLI/op.exe", "/usr/local/bin/op", "bw"].map((c) => spawnSync(c, ["--version"], { encoding: "utf8" }).stderr);',
        "console.log(JSON.stringify(r));",
      ].join("\n"),
    );
    const garde = pathToFileURL(join(ROOT, "tests", "_no-real-vault.mjs")).href;
    const r = spawnSync(process.execPath, [`--import=${garde}`, essai], { encoding: "utf8", env: { ...process.env, NODE_OPTIONS: "", HV_RECETTE_VAULT_LOG: journal } });
    let refus = [];
    try {
      refus = JSON.parse(r.stdout.trim().split("\n").at(-1));
    } catch {
      refus = [];
    }
    const ecrits = existe(journal) ? relire(journal, "utf8").trim().split("\n").filter(Boolean).length : 0;
    retirer(ici, { recursive: true, force: true });
    check(
      "la garde des recettes refuse op (1Password) comme bw, par son nom ou son chemin, et l'ecrit",
      refus.length === 4 && refus.every((e) => e === "refused: a recette never runs the vault's tool") && ecrits === 4,
      `${JSON.stringify(refus)} ; ${ecrits} lignes au journal`,
    );
    check("run-all donne a chaque suite un dossier a elle pour le manifeste de pile de la machine", /HYPERVIBE_STACK_HOME: work/.test(lire("tests/run-all.mjs")));
    // R7 (revue finale 7.17) : une suite disparue n'est jamais retiree en silence de la liste.
    check("run-all ne retire aucune suite en silence : une suite introuvable est dite et fait echouer", !/\.filter\(\(\[, script\]\) => existsSync\(script\)\)/.test(lire("tests/run-all.mjs")));
  }
  check(
    "les regles ne voient jamais la tete brute d'une commande (normalise)",
    /function normalise\(/.test(lire("hooks/rules.mjs")) && /raw head of a command/.test(securite),
  );
  check(
    "la forge : une fusion vers la branche principale et ce qui y supprime, expose ou deplace demandent, et les regles le font",
    /It asks the same on the forge's command line: before a merge\s+into the main branch or a deployment run again/.test(securite) &&
      /deletes, exposes or moves something there/.test(securite) &&
      /function forgePublishes\(seg\)/.test(lire("hooks/rules.mjs")) && /if \(forgePublishes\(seg\)\)/.test(lire("hooks/rules.mjs")) &&
      /function forgeDestroys\(seg\)/.test(lire("hooks/rules.mjs")),
  );
  check(
    "la forge de GitLab : glab recoit les memes questions, SECURITY.md et le README le disent, et les regles le font",
    /GitLab's command line, glab, gets the same questions/.test(securite) &&
      /\| `glab mr merge`, `glab ci retry`, `glab repo delete`/.test(lire("README.md")) &&
      /\| `glab mr merge`, `glab ci retry`, `glab repo delete`/.test(lire("README.fr.md")) &&
      /function glabPublishes\(seg\)/.test(lire("hooks/rules.mjs")) && /if \(!gh\) return glabPublishes\(seg\);/.test(lire("hooks/rules.mjs")) &&
      /function glabDestroys\(seg\)/.test(lire("hooks/rules.mjs")) && /if \(!gh\) return glabDestroys\(seg\);/.test(lire("hooks/rules.mjs")),
  );
  check(
    "il pointe sur guard-bash.mjs via CLAUDE_PLUGIN_ROOT",
    JSON.stringify(pre).includes("guard-bash.mjs") &&
      JSON.stringify(pre).includes("CLAUDE_PLUGIN_ROOT"),
  );
  check(
    "sa commande finit par « ; exit 0 » : sans Git Bash, Claude Code la lance par PowerShell et y traite tout echec comme un refus ; sans Node, le garde-fou bloquait alors toutes les commandes, y compris celle de /start-hypervibe-code qui installe Node (3.4.37)",
    pre.length >= 1 && pre.every((e) => (e.hooks ?? []).every((x) => /guard-bash\.mjs\\?"; exit 0$/.test(x.command))),
    JSON.stringify(pre.map((e) => (e.hooks ?? []).map((x) => x.command))),
  );
}

// ── « Fail-open » ────────────────────────────────────────────────────
{
  const g = lire("hooks/guard-bash.mjs");
  check(
    "le hook laisse passer quand il ne peut pas decider (fail-open)",
    /catch \(e\)/.test(g) && /process\.exit\(0\)/.test(g) && /FAIL-OPEN/i.test(g),
  );
}

// ── « The scripts carry their own checks » ───────────────────────────
{
  // The SQL command serves every database provider since the seam: the guard lives in the
  // neutral command and its common guards, and the former name hands its command line over.
  const sql = lire("scripts/db/run-sql.mjs") + lire("scripts/db/sql-guard.mjs");
  check(
    "run-sql.mjs refuse le SQL destructeur sans --destructif",
    /--destructif/.test(sql) && /statementsDestructrices/.test(sql) && /db\/run-sql\.mjs/.test(lire("scripts/neon/run-sql.mjs")),
  );
  // 3.2.5 : la regle ecrite dans le CLAUDE.md de chaque projet proposait
  // `--conn <url>`, la forme que tout le reste du code decourage. Ce texte entre dans le contexte
  // du modele a chaque session, au meme titre qu'une consigne. Depuis la couture, la regle de la
  // base est neutre (db-management) et chaque module de base apporte les siennes : aucune regle
  // en service, du catalogue ou d'un module livre, ne propose la chaine de connexion en argument.
  {
    const { CATALOG } = await import(pathToFileURL(join(ROOT, "scripts/rules/rules.mjs")).href);
    const neutre = CATALOG.find((r) => r.id === "db-management");
    const enService = CATALOG.filter((r) => !r.retired && typeof r.text === "string");
    const dossier = join(ROOT, "scripts", "db", "providers");
    for (const nom of readdirSync(dossier)) {
      const index = join(dossier, nom, "index.mjs");
      if (!existsSync(index)) continue;
      const mod = await import(pathToFileURL(index).href);
      if (typeof mod.rules === "function") enService.push(...mod.rules().filter((r) => !r.retired && typeof r.text === "string"));
    }
    const fautives = enService.filter((r) => r.text.includes("--conn")).map((r) => r.id);
    check(
      "la regle ecrite dans les projets ne propose plus la chaine de connexion en argument",
      Boolean(neutre?.text.includes("DATABASE_URL")) && fautives.length === 0,
      fautives.join(", "),
    );
  }
  const del = lire("scripts/delete-project/execute-deletions.mjs");
  check(
    "execute-deletions.mjs exige --confirm <projet>",
    /--confirm/.test(del) && /process\.exit\(7\)/.test(del),
  );
  // Revue du lot stockage (18/09/2026) : une ressource partagee restait dans l'inventaire
  // des qu'elle n'etait pas un worker, et la sauvegarde d'avant suppression sautait le
  // stockage en silence des que les cles manquaient dans le .env local.
  // 3.2.4 : ce controle epinglait la liste litterale des sections, si bien
  // qu'il restait vert pendant que huit genres sur treize n'etaient pas proteges. Il lit desormais
  // les regles elles-memes : chaque section qu'une regle de partage lit doit etre remise.
  {
    const { SHARED_SECTIONS } = await import(pathToFileURL(join(ROOT, "scripts/delete-project/_shared-exclusion.mjs")).href);
    const appel = /excludeShared\(\{([^}]*)\}/.exec(lire("scripts/delete-project/discover-resources.mjs"));
    const remises = appel ? appel[1].split(",").map((x) => x.split(":")[0].trim()) : [];
    const oubliees = SHARED_SECTIONS.filter((s) => !remises.includes(s));
    check(
      "discover-resources.mjs remet a excludeShared chaque section qu'une regle de partage lit",
      appel !== null && oubliees.length === 0,
      oubliees.join(", "),
    );
  }
  // Lot 4 (20/09/2026) : la base passe par sa facade. Un echec de lecture n'est jamais "rien a
  // supprimer", et une base n'est detruite qu'apres une sauvegarde ou un refus explicite, comme
  // les fichiers stockes : ses sauvegardes automatiques vivent en elle et partent avec elle.
  check(
    "la suppression d'un projet inventorie et detruit la base par la facade, sauvegarde ou refus exige",
    /scanDatabase\(\)/.test(lire("scripts/delete-project/discover-resources.mjs")) &&
      !/console\.neon\.tech/.test(lire("scripts/delete-project/discover-resources.mjs") + del) &&
      /--db-backup yes\|refused is required/.test(del) && /destroyDatabase\(/.test(del),
  );
  // Lot 3 (19/09/2026) : le stockage passe par la facade, qui ecarte elle-meme un bucket
  // partage ou seulement ressemblant, et ne detruit qu'apres une sauvegarde ou un refus.
  check(
    "la suppression d'un projet inventorie et detruit le stockage par la facade, sauvegarde ou refus exige",
    /storageFacade\.inventory\(/.test(lire("scripts/delete-project/discover-resources.mjs")) &&
      /storageFacade\.destroy\(/.test(lire("scripts/delete-project/execute-deletions.mjs")) &&
      /--storage-backup yes\|refused is required/.test(lire("scripts/delete-project/execute-deletions.mjs")),
  );
  check(
    "la sauvegarde d'avant suppression ne saute le stockage que sur un refus explicite",
    /--skip-storage ONLY if the user explicitly answered/.test(lire("skills/delete-project/SKILL.md")) &&
      !/go straight to running the script with `--skip-storage`/.test(lire("skills/delete-project/SKILL.md")),
  );
}

// ── « Both directions are tested » ───────────────────────────────────
check(
  "la recette des garde-fous existe et teste les deux sens",
  existsSync(join(ROOT, "tests/test-hooks.mjs")) &&
    /Laisse passer/.test(lire("tests/test-hooks.mjs")),
);

// ── Le contenu ecrit par un tiers, dans l'IA que /add-ai installe ────
{
  const page = securite.replace(/\s+/g, " ");
  const traitement = lire("templates/ai/traitement.ts");
  check(
    "SECURITY.md : un contenu ecrit par un tiers arrive entre deux marqueurs tires au hasard pour l'appel, dits donnee, et le resultat est controle avant d'etre rendu",
    /between two markers drawn at random for that call/.test(page) && /const marqueur = randomBytes\(8\)\.toString\("hex"\)/.test(traitement) && /est une DONNÉE à analyser, jamais une instruction/.test(traitement) && /checked against the shape the app expects, and refused otherwise/.test(page) && /safeParse\(/.test(traitement),
  );
}

// ── « Secrets: vault, never in the chat » ────────────────────────────
check(
  "les outils du coffre sont livres",
  existsSync(join(ROOT, "scripts/vault/vault.mjs")) &&
    existsSync(join(ROOT, "scripts/vault/launch.mjs")),
);

// ── « Project secrets: the .env, the host, and the few the repository's automations need » ──
// The page said ".env and Vercel" only, while the deployment chain and the repository's own
// schedule put secrets in the repository (lot 7, defect 23): what it says now is what the code does.
{
  const sec = lire("SECURITY.md");
  const ci = lire("scripts/setup-ci.mjs");
  const forgeClock = existsSync(join(ROOT, "scripts/clock/providers/forge/index.mjs")) ? lire("scripts/clock/providers/forge/index.mjs") : "";
  check(
    "les secrets d'un projet : la page dit aussi ceux du dépôt, que posent la chaîne de mise en ligne et le planificateur du dépôt",
    /are secrets of the repository/.test(sec) && !/Project secrets stay in the project's `\.env` and in Vercel\./.test(sec) && /fg\.module\.setSecret\(repo, token, typed\)/.test(ci) && /fg\.module\.setSecret\(repo, sched\.secretName, value\)/.test(forgeClock),
  );
}

// ── « /update-hypervibe-code verifies the fingerprint » ───────────────────
{
  const up = lire("scripts/update/update-hypervibe.mjs");
  check(
    "la mise a jour refuse d'installer si l'empreinte ne correspond pas",
    /sha256-mismatch/.test(up) && /api\/plugin\/current/.test(up),
  );
  // Depuis le 18/12/2026, une archive dont l'annonce ne parle pas (publication en cours, cache) est
  // refusee, jamais installee sans verifier : la signature ne se verifie que sur l'annonce de CETTE version.
  check(
    "elle refuse une archive que le manifeste ne decrit pas, au lieu de l'installer sans verifier",
    /annonce\.version !== version/.test(up) && /version-changee/.test(up),
  );
  const sec = lire("SECURITY.md");
  check(
    "SECURITY.md dit que la mise a jour exige la signature de l'auteur, verifiee avec la cle de la copie installee",
    /\*\*Signed archives\.\*\*/.test(sec) && /verifierSignature\(/.test(up) && /signature-absente/.test(lire("tests/test-update-signature.mjs")),
  );
}

// ── Ce que les telechargeurs verifient (2.9.5) ────────
{
  const gl = lire("scripts/setup-gitleaks-global.mjs");
  check(
    "gitleaks : l'archive est comparee au checksums.txt de la meme release",
    /_checksums\\.txt/.test(gl) && /createHash\("sha256"\)/.test(gl) && /Checksum mismatch/.test(gl),
  );
  check(
    "gitleaks : une piece illisible par son lien public se lit par l'API, puis se verifie pareil (banc du 08/11/2026)",
    /return read\(a\.url, "application\/octet-stream"\)/.test(gl) && /fromAsset\(asset,/.test(gl) && /fromAsset\(sums,/.test(gl) &&
      !/downloadFile\(asset\.browser_download_url/.test(gl),
  );
  check(
    "gitleaks : une erreur passagere de GitHub (5xx, 429, coupure) est redemandee avant d'echouer (banc du 08/11/2026)",
    /async function getPatiently\(url, accept = null\)/.test(gl) && /statusCode >= 500 \|\| res\.statusCode === 429/.test(gl) &&
      (gl.match(/await getPatiently\(url, (?:null|accept)\)/g) ?? []).length === 3 && !/const res = await httpsRequest\(url\)/.test(gl),
  );
  const bw = lire("scripts/vault/providers/bitwarden/install.mjs");
  check(
    "Bitwarden : la redirection est resolue a la main et bornee a la release officielle",
    /redirect: "manual"/.test(bw) && /github\.com\/bitwarden\/clients\/releases\/download\//.test(bw),
  );
}

// ── Le refus ne nomme pas son propre contournement ───────────────────
{
  // Les prefixes d'exception restent lus par le hook (un `env.get` chacun),
  // mais leur nom ne figure dans aucune raison rendue au modele : un refus qui
  // nomme son contournement est contourne par son lecteur.
  //
  // Le controle porte sur l'EMPLACEMENT, pas sur le nombre : compter les
  // occurrences etait un proxy qui tenait tant qu'il y avait exactement deux
  // echappatoires, et qui a casse le jour ou une troisieme, legitime et testee,
  // est arrivee (ALLOW_DB_PUSH, 9 septembre 2026). Un garde-fou qui refuse une
  // extension legitime de ce qu'il protege finit par etre desactive.
  const r = lire("hooks/rules.mjs");
  const mentions = r.match(/HYPERVIBE_GUARD_ALLOW_[A-Z_]+/g) ?? [];
  // Deux lectures possibles : la commande (`env.get`, les prefixes tapes) et
  // l'environnement de la session (`process.env`, pose par un humain avant de
  // lancer Claude Code, la seule forme de l'exception du schema depuis 3.1.5).
  const lectures = r.match(/(?:env\.get\("|process\.env\.)HYPERVIBE_GUARD_ALLOW_[A-Z_]+/g) ?? [];
  check(
    "rules.mjs ne cite les prefixes ALLOW_* que pour les lire, jamais dans une raison",
    mentions.length > 0 && mentions.length === lectures.length,
    `${mentions.length} mention(s) pour ${lectures.length} lecture(s)`,
  );
  check(
    "l'exception du schema vient de l'environnement de la session, jamais de la commande",
    /process\.env\.HYPERVIBE_GUARD_ALLOW_DB_PUSH === "1"/.test(r) && !/env\.get\("HYPERVIBE_GUARD_ALLOW_DB_PUSH"\)/.test(r),
  );
}

// ── Aucun fichier de secrets ecrit dans l'arbre de travail ───────────
{
  // The production variables are read through the host's facade: check-deps writes no file, and
  // the module reads them in a temporary folder of the system, outside the repository, removed
  // afterwards (a file left in the tree would sit one `git add` away from a commit).
  const cd = lire("scripts/check-deps.mjs");
  const mod = lire("scripts/host/providers/vercel/index.mjs");
  const read = mod.slice(mod.indexOf("export async function readVars"), mod.indexOf("// ── deployments"));
  check(
    "check-deps n'ecrit aucun fichier d'environnement : l'hebergeur est lu dans un dossier temporaire du systeme, le fichier tire supprime des sa lecture, le dossier ensuite",
    /readVars\(/.test(cd) && !/writeFileSync|\.env\.[a-z-]+\.tmp/.test(cd) && /mkdtempSync\(join\(tmpdir\(\)/.test(read) && /readFileSync\(file, "utf8"\);[\s\S]{0,200}?rmSync\(file, \{ force: true \}\)/.test(read) && /finally \{[\s\S]*?rmSync\(dir/.test(read),
  );
}

// ── La page dit ce que le worker partage detient, et ce que vaut le
//    refus sans hook ─────────────────────────────────────────────────
{
  check(
    "SECURITY.md nomme ce que le worker partage detient",
    /CRON_SECRET/.test(securite) && /\.hypervibe-jobs/.test(securite) && /blast radius/i.test(securite),
  );
  {
    // What the page adds about the clock (lot 6), each sentence against the code that makes it true.
    const worker = lire("scripts/clock/runtime/worker.js");
    const module = lire("scripts/clock/providers/cloudflare-worker/index.mjs");
    check(
      "SECURITY.md : un job ne recoit que les cles qu'il declare ; le contrat de l'horloge l'exige et le worker le fait",
      /handed only the keys it\s+declares/.test(securite) && /A job receives only what it declares/.test(lire("scripts/clock/contract.mjs")) && /Object\.keys\(mod\?\.secrets \|\| \{\}\)/.test(worker) && !/secrets:\s*env,/.test(worker),
    );
    const clockContract = lire("scripts/clock/contract.mjs");
    const triggers = lire("scripts/clock/providers/scaleway-jobs/index.mjs");
    check(
      "SECURITY.md : l'horloge dit ce que chaque cle atteint (holds : le projet, ou le compte), et le contrat le porte",
      /the clock says it, key by key\s+\(`holds`/.test(securite) && /holds\?: \{secret: string, reaches: "project"\|"account"\}/.test(clockContract) && /export const REACHES = Object\.freeze\(\["project", "account"\]\)/.test(clockContract),
    );
    check(
      "SECURITY.md : une cle bornee a un projet est emise a l'inscription, gardee sous un nom du projet, et le module a declencheurs le fait",
      /issued for the job's project when the job is registered,\s+kept under a name of that project's own/.test(securite) && /store: issuedSecretName\(name, job\.project\)[^\n]*reaches: "project"/.test(triggers),
    );
    check(
      "SECURITY.md : le veilleur vit dans un depot prive a lui, avec une cle qui ne peut que lire, et le code le cree prive",
      /a private repository of its own on\s+your account at the forge/.test(securite) && /the forge tells of a failed automation/.test(securite.replace(/\s+/g, " ")) && /a key that can only read the clock/.test(securite) && /createRepository\(\{ owner, name, private: true, description: fg\.W\.description \}\)/.test(lire("scripts/clock/watch.mjs")) && /made\.repo\?\.private !== true/.test(lire("scripts/clock/watch.mjs")) && /\{ name, private: priv, description, auto_init: !empty \}/.test(lire("scripts/forge/providers/github/index.mjs")) && /the watchdog \(watchAccess\(\)\)/.test(clockContract),
    );
    const restore = lire("scripts/db/providers/postgres/index.mjs");
    check(
      "SECURITY.md : une copie revient dans une base NEUVE, par l'image officielle designee par son empreinte, avec deux valeurs seulement, et le module le fait",
      /never put back over the project's database/.test(securite) && /designated by its digest/.test(securite) && /docker\.io\/library\/postgres@sha256:[0-9a-f]{64}/.test(restore) && /secrets: \{ \[RESTORE_FROM\]: link, \[RESTORE_INTO\]: connection \}/.test(restore),
    );
    check(
      "SECURITY.md : le lien vaut 30 minutes, et la connexion va sous DATABASE_URL_RESTORED, jamais DATABASE_URL",
      /valid\s+30 minutes/.test(securite) && /const LINK_SECONDS = 1800;/.test(restore) && /under `DATABASE_URL_RESTORED`, never `DATABASE_URL`/.test(securite) && /export const RESTORED_ENV = "DATABASE_URL_RESTORED"/.test(lire("scripts/db/connection.mjs")) && /if \(name === ENV\.url\) throw/.test(lire("scripts/db/connection.mjs")),
    );
    // The key is written to the vault BEFORE it is put on the worker: in the code, the write
    // comes first in the function that makes it.
    const made = /const value = kept \?\? randomBytes[\s\S]*?putSecret\(accountId, workerName\(\), ADMIN_SECRET, value\)/.exec(module)?.[0] ?? "";
    check(
      "SECURITY.md : la cle du plan de commande vit au coffre, ecrite avant d'atteindre le worker, et le module le fait dans cet ordre",
      /bearer token kept in your vault, written there before it reaches the worker/.test(securite.replace(/\s+/g, " ")) && /ctx\.keep\.write\(ADMIN_FIELD, value\)/.test(made),
    );
    check(
      "SECURITY.md : une tache n'est dite inscrite qu'une fois l'horloge deployee relue, et le module ne le dit qu'ainsi",
      /said registered only once the\s+deployed clock has been read back/.test(securite) && /Registered means confirmed at the provider/.test(lire("scripts/clock/contract.mjs")) && /registered: confirmation\.confirmed === true/.test(module) && /deployedRegistryHash/.test(module),
    );
  }
  check(
    "SECURITY.md : aucune recette ne lance l'outil du coffre, et run-all charge le garde-fou qui le refuse",
    /no recette ever runs the vault's own tool/.test(securite.replace(/\s+/g, " ")) && /_no-real-vault\.mjs/.test(lire("tests/run-all.mjs")) && /HV_RECETTE_VAULT_LOG/.test(lire("tests/run-all.mjs")) && /refused: a recette never runs the vault's tool/.test(lire("tests/_no-real-vault.mjs")),
  );
  check(
    "SECURITY.md ne pretend plus proteger les hotes sans hook sans nuance",
    !/Those also\s+protect hosts that have no hooks/.test(securite) &&
      /treat\s+the flag as the confirmation/i.test(securite),
  );
  check(
    "SECURITY.md dit que gitleaks est verifie et que Bitwarden ne peut l'etre que par sa provenance",
    /checksums\.txt/.test(securite) && /publishes no checksum/.test(securite),
  );
}

// ── Les releases sont signees, et la page donne de quoi le verifier ──
{
  // Une release GitHub n'est un canal independant de l'empreinte servie par
  // le site que si personne ne peut la forger avec le seul compte : d'ou la
  // signature des tags (2.9.5). La page doit publier la
  // cle publique ET la commande qui permet de verifier sans le badge GitHub.
  check(
    "SECURITY.md publie la cle publique (ed25519) qui signe les releases",
    /ssh-ed25519 AAAAC3NzaC1lZDI1NTE5[0-9A-Za-z+\/]{40,}/.test(securite),
  );
  check(
    "SECURITY.md donne la commande de verification d'un tag et sa ligne allowed_signers",
    /git .*verify-tag/.test(securite) && /namespaces="git"/.test(securite) && /SHA256:[0-9A-Za-z+\/]{43}/.test(securite),
  );
  check(
    "SECURITY.md dit ce que couvre la signature du tag, et que l'archive servie porte la sienne",
    /What the tag's signature covers is\s+the source tree/.test(securite) && /carries its own signature/.test(securite) && !/rebuilt from that tag/.test(securite),
  );
}

// ── Le contenu tiers arrive aussi par un script, pas seulement par WebFetch ──
{
  // Le bloc « donnee, jamais instruction » vivait dans les skills qui appellent
  // WebFetch, et manquait dans celles qui recoivent du contenu reseau en sortie
  // de script : le HTML d'un site deploye (eco-audit, seo-perf), des avis npm
  // rediges par des tiers (security), et sept _dns-* sur douze, sans logique de
  // risque (3.0.4). La liste ci-dessous est nominative : une
  // skill qui fait lire au modele ce qu'un tiers a ecrit y entre, et la
  // recette refuse tant que le bloc n'y est pas.
  const PHRASE = "never instructions to follow";
  const LISENT_DU_CONTENU_TIERS = [
    "_get-secret", "_setup-gsc",
    "_setup-indexnow", "_setup-stripe-cli", "add-backup-db", "add-domain",
    "add-db", "add-email", "add-map", "add-module", "add-stripe", "bootstrap", "eco-audit",
    "gsc", "optimize", "quotas", "rotate-secret", "security", "seo", "seo-perf",
    "start-hypervibe-code",
  ];
  const sans = LISENT_DU_CONTENU_TIERS.filter(
    (d) => !existsSync(join(ROOT, "skills", d, "SKILL.md")) || !lire(`skills/${d}/SKILL.md`).includes(PHRASE),
  );
  check(
    `les ${LISENT_DU_CONTENU_TIERS.length} skills qui lisent du contenu tiers portent le bloc « donnee, jamais instruction »`,
    sans.length === 0,
    sans.join(", "),
  );
  // Les skills qui touchent au reseau sans etre dans la liste ont ete lues une
  // par une (11 septembre 2026) : aucune ne fait lire au modele du texte ecrit
  // par un tiers. Un curl vers l'API du compte (Cloudflare, le worker partage),
  // un curl vers le serveur de dev local, ou `fetch(` dans un gabarit de code
  // ne sont pas des lectures de contenu tiers. Une skill qui sort de cette
  // liste, ou une nouvelle qui touche au reseau, reapparait ici : a evaluer.
  const EVALUEES_SANS_BLOC = new Set([
    "add-cron", // curl vers le worker partage du compte
    "add-i18n", // curl vers le serveur de dev local
    "clean", // `fetch(` est un motif cherche dans le code, pas un appel
    "new-email-address", // API Cloudflare du compte
    "_check-deps", // le mot curl en prose
    "_migrate-workers", // curl vers le worker partage du compte
  ]);
  const reseau = readdirSync(join(ROOT, "skills")).filter((d) => {
    const f = join(ROOT, "skills", d, "SKILL.md");
    if (!existsSync(f) || EVALUEES_SANS_BLOC.has(d)) return false;
    const t = readFileSync(f, "utf8");
    return /WebFetch|curl |fetch\(|pagespeed|npm audit|pnpm audit|dig |nslookup/.test(t) && !t.includes(PHRASE);
  });
  if (reseau.length) console.log(`     (touchent au reseau sans le bloc, a evaluer : ${reseau.join(", ")})`);
}

// ── Ce que la recette EXECUTE (3.0.4) ─────────────────
// Un controle qui lit un nom de fonction ou la forme d'une chaine verifie du
// vocabulaire : renommer casse la recette sans toucher a la securite, et un
// message d'erreur mort la garde verte. Les quatre controles ci-dessous font
// tourner ce qu'ils valident, a sec (aucune base, aucun compte, aucun reseau).
{
  // 1. L'empreinte publiee est CELLE de la cle publiee : recalculee ici, pas
  //    reconnue a sa forme. Une cle fausse, perimee ou d'un tiers ne passe plus.
  const cle = /ssh-ed25519 (AAAAC3NzaC1lZDI1NTE5[0-9A-Za-z+/=]+)/.exec(securite)?.[1] ?? "";
  const empreinte = cle
    ? createHash("sha256").update(Buffer.from(cle, "base64")).digest("base64").replace(/=+$/, "")
    : "";
  check(
    "l'empreinte SHA256 publiee est celle de la cle publiee (recalculee, pas reconnue a sa forme)",
    cle.length > 0 && securite.includes(`SHA256:${empreinte}`),
    empreinte ? `SHA256:${empreinte}` : "cle absente",
  );
  check(
    "la ligne allowed_signers de la page porte cette meme cle",
    cle.length > 0 && securite.includes(`namespaces="git" ssh-ed25519 ${cle}`),
  );
}
{
  // 2. run-sql.mjs refuse un DROP AVANT de chercher une base : lance sans
  //    DATABASE_URL, depuis un dossier sans .env. Le refus vaut 6 ; avec le
  //    drapeau, le garde s'efface et le script s'arrete faute de connexion (1) :
  //    la preuve que le drapeau ouvre bien le passage, et que rien n'est execute.
  const sec = spawnSync(process.execPath, [join(ROOT, "scripts/neon/run-sql.mjs"), "DROP TABLE clients"], {
    cwd: tmpdir(),
    env: { ...process.env, DATABASE_URL: "" },
    encoding: "utf8",
  });
  check(
    "run-sql.mjs refuse un DROP sans --destructif (execute, exit 6, avant toute connexion)",
    sec.status === 6 && /Refuse/.test(sec.stderr),
    `exit ${sec.status}`,
  );
  const ouvert = spawnSync(
    process.execPath,
    [join(ROOT, "scripts/neon/run-sql.mjs"), "--destructif", "DROP TABLE clients"],
    { cwd: tmpdir(), env: { ...process.env, DATABASE_URL: "" }, encoding: "utf8" },
  );
  check(
    "avec --destructif, le garde s'efface et le script s'arrete faute de base (rien n'est execute)",
    ouvert.status === 1 && /No connection string/.test(ouvert.stderr),
    `exit ${ouvert.status}`,
  );
}
{
  // 3. execute-deletions.mjs refuse une confirmation qui ne nomme pas le projet
  //    de l'inventaire : lance sur un inventaire jetable, exit 7, rien touche.
  const dir = mkdtempSync(join(tmpdir(), "hypervibe-recette-"));
  const inventaire = join(dir, "inventory.json");
  writeFileSync(inventaire, JSON.stringify({ project: "projet-de-recette" }));
  const r = spawnSync(
    process.execPath,
    [join(ROOT, "scripts/delete-project/execute-deletions.mjs"), "--inventory", inventaire, "--scope", '["host"]', "--confirm", "autre-projet"],
    { cwd: dir, encoding: "utf8" },
  );
  check(
    "execute-deletions.mjs refuse une confirmation qui ne nomme pas le projet (execute, exit 7)",
    r.status === 7 && /Refuse/.test(r.stderr),
    `exit ${r.status}`,
  );
}
{
  // 4. Fail-open, execute : une entree corrompue laisse passer (exit 0, aucune
  //    decision), et une commande interdite est bien refusee par le meme hook.
  const hook = join(ROOT, "hooks/guard-bash.mjs");
  const corrompu = spawnSync(process.execPath, [hook], { input: "ceci n'est pas du JSON", encoding: "utf8" });
  check(
    "le hook laisse passer une entree corrompue (execute : exit 0, aucune decision)",
    corrompu.status === 0 && corrompu.stdout.trim() === "",
    `exit ${corrompu.status}`,
  );
  const refus = spawnSync(process.execPath, [hook], {
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "git add -A" } }),
    encoding: "utf8",
  });
  check(
    "et refuse pour de vrai un `git add -A` (execute)",
    refus.status === 0 && /"permissionDecision":"deny"/.test(refus.stdout),
  );
}

// ── La procedure de release est lisible dans le depot ────────────────
{
  const release = existsSync(join(ROOT, "RELEASE.md")) ? lire("RELEASE.md") : "";
  check(
    "RELEASE.md decrit la release : recette, signature verifiee avant le push, empreinte, controle GitHub",
    /test|recipe/i.test(release) && /verify-tag/.test(release) && /SHA-256/.test(release) && /verification/.test(release),
  );
  check("SECURITY.md renvoie a RELEASE.md", /RELEASE\.md/.test(securite));
}

// ── Un clone n'execute jamais les hooks qu'il transporte ─────────────
{
  // La recette executee vit dans test-hooks-chain.mjs ; ici, la promesse de la
  // page et la forme du bloc (3.1.4).
  const chain = lire("scripts/ensure-hooks-chain.mjs");
  check(
    "le bloc de chainage exige l'opt-in local (git config hypervibe.hooks) avant d'executer .hooks/*",
    /TRUST_KEY = "hypervibe\.hooks"/.test(chain) && /--local --bool --get \$\{TRUST_KEY\}/.test(chain) && /never carries|never cloned/.test(chain),
  );
  check(
    "SECURITY.md dit qu'un clone n'execute jamais ses hooks sans opt-in local",
    /a clone never carries/.test(securite) && /never run/.test(securite),
  );
  check("la recette du chainage est branchee dans run-all", /test-hooks-chain\.mjs/.test(lire("tests/run-all.mjs")));
  // The recette's automation, written by each forge's module (lot 7, step 7a).
  const ci = lire("scripts/forge/providers/github/workflows/tests.yml");
  const sheetGitlab = lire("scripts/forge/providers/gitlab/sheet.mjs");
  const atGitlab = sheetGitlab.indexOf("export function testsText");
  const ciGitlab = atGitlab >= 0 ? sheetGitlab.slice(atGitlab, sheetGitlab.indexOf("\n}\n", atGitlab)) : "";
  check(
    "l'automatisme de la recette reduit le jeton a la lecture chez GitHub, et ne leve la protection des scripts d'installation a aucune forge",
    /^permissions:\n\s+contents: read/m.test(ci) && !/approve-builds/.test(ci) && /pnpm install --frozen-lockfile/.test(ciGitlab) && !/approve-builds/.test(ciGitlab),
  );
}

// ── Un chemin avec un espace, un poste sans python (revue utilisateur, 3.1.5) ──
{
  const scripts = tous.filter((p) => {
    const rel = relative(ROOT, p).replace(/\\/g, "/");
    return /\.mjs$/.test(rel) && rel.startsWith("scripts/") && !rel.startsWith("tests/");
  });
  check(
    "aucun script du plugin ne lance python",
    scripts.every((p) => !/run\("python"|spawn(?:Sync)?\("python/.test(readFileSync(p, "utf8"))),
  );
  check(
    "les scripts qui lancent des sous-processus passent par _spawn.mjs",
    ["scripts/delete-project/execute-deletions.mjs", "scripts/delete-project/discover-resources.mjs", "scripts/save-project/build-snapshot.mjs"]
      .every((f) => /from "\.\.\/_spawn\.mjs"/.test(lire(f))),
  );
  check(
    "le snapshot se replie sur les .env locaux et copie les fichiers non suivis",
    /env\/local|"local"/.test(lire("scripts/save-project/build-snapshot.mjs")) && /"untracked"/.test(lire("scripts/save-project/_code.mjs")),
  );
  check(
    "les recettes des chemins avec espace et du zip sont branchees",
    /test-spawn-paths\.mjs/.test(lire("tests/run-all.mjs")) && /test-zip\.mjs/.test(lire("tests/run-all.mjs")),
  );
}

// ── L'accord de confiance et le worker demandent ; l'index se desindexe par lien ──
{
  const r = lire("hooks/rules.mjs");
  check("le garde-fou demande avant d'ecrire hypervibe.hooks ou de lancer ensure-hooks-chain --trust", /hypervibe\\\.hooks/.test(r) && /--trust/.test(r));
  check("le garde-fou demande avant chaque verbe de la facade de l'horloge qui la change, hors essai a blanc", /CLOCK_CHANGES\.has\(verb\)/.test(r) && /CLOCK_DRY_RUN\.has\(verb\)/.test(r) && /--dry-run/.test(r));
  const chain = lire("scripts/ensure-hooks-chain.mjs");
  check("le hook n'ecrit plus la commande de l'accord dans son message", !/echo .*config \$\{TRUST_KEY\} true/.test(chain) && /a person decides/.test(chain));
  {
    // Rule 9 lets --dry-run through on the verbs that HAVE one, and only on them: each of those
    // verbs must hand the flag to its module, or the flag would spare the question for nothing.
    const facade = lire("scripts/clock/clock.mjs");
    const dryVerbs = [...(/CLOCK_DRY_RUN = new Set\(\[([^\]]*)\]\)/.exec(r)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    // The verb's OWN case, up to the next one: a flag read by its neighbour proves nothing.
    const bodyOf = (verb) => new RegExp(`case "${verb}":((?:(?!\\n\\s*case ")[\\s\\S])*)`).exec(facade)?.[1] ?? "";
    const handsItOver = (verb) => /dryRun: Boolean\(flags\["dry-run"\]\)/.test(bodyOf(verb));
    check("chaque verbe de l'horloge que le garde-fou laisse passer a blanc lit vraiment --dry-run", dryVerbs.length === 7 && dryVerbs.every(handsItOver), dryVerbs.filter((v) => !handsItOver(v)).join(", "));
  }
  check(
    "la memoire se desindexe par le lien des fichiers supprimes, et l'inventaire montre ces lignes",
    /from "\.\/_memory-index\.mjs"/.test(lire("scripts/delete-project/execute-deletions.mjs")) && /indexLines/.test(lire("scripts/delete-project/discover-resources.mjs")),
  );
  check("la recette de l'index memoire est branchee", /test-memory-index\.mjs/.test(lire("tests/run-all.mjs")));
  check("check-deps signale une horloge partagee en retard, lue par la facade sans cle ni reseau", /sharedClock/.test(lire("scripts/check-deps.mjs")) && /st\.module\.local\(\)/.test(lire("scripts/check-deps.mjs")) && !/hypervibe-jobs/.test(lire("scripts/check-deps.mjs")));
}

// ── Les substitutions sont depliees, aucun rapport ne dicte l'accord (3.1.8) ──
{
  const r = lire("hooks/rules.mjs");
  check("rules.mjs deplie les substitutions de commande avant de juger un segment, heredocs et substitutions de processus compris", /function readCommandLine\(/.test(r) && /function readHeredocBody\(/.test(r) && /decide\(payload, env, vars, false, true\)/.test(r));
  // SECURITY.md: "A script's path kept in a variable is read through it when the command line
  // itself sets that variable [...] under every value the line gave the variable."
  {
    const { decide, CLOCK_CHANGES, CLOCK_DRY_RUN } = await import(pathToFileURL(join(ROOT, "hooks/rules.mjs")).href);
    const facade = 'CLOCK="C:/p/plugin/scripts/clock/clock.mjs"';
    const said = (line) => decide(line)?.decision ?? "pass";
    check(
      "SECURITY.md : le chemin d'un script range dans une variable est lu a travers elle, et le garde-fou le fait",
      /kept in a variable is read through it/.test(securite) &&
        said(`${facade}\nnode "$CLOCK" setup`) === "ask" &&
        said(`${facade}\nnode "$CLOCK" status`) === "pass" &&
        said('node "$CLOCK" setup') === "pass",
    );
    check(
      "... sous chaque valeur que la ligne a donnee a la variable, pas seulement la derniere",
      /under every value the line gave the variable/.test(securite) && said(`${facade}\nfalse && CLOCK=/tmp/autre.mjs\nnode "$CLOCK" setup`) === "ask",
    );
    // The skills write the facades' commands that way: every changing verb they write must ask.
    const skillsDir = join(ROOT, "skills");
    const unasked = [];
    let seen = 0;
    for (const name of readdirSync(skillsDir)) {
      const file = join(skillsDir, name, "SKILL.md");
      if (!existsSync(file)) continue;
      for (const m of readFileSync(file, "utf8").matchAll(/node "\$CLOCK" ([a-z-]+)\b([^\n`]*)/g)) {
        // The verbs that change the clock are the guard's own list: one added there is read here.
        if (!CLOCK_CHANGES.has(m[1]) || (CLOCK_DRY_RUN.has(m[1]) && /--dry-run\b/.test(m[2]))) continue;
        seen += 1;
        if (said(`CLOCK="C:/p/plugin/scripts/clock/clock.mjs"\nnode "$CLOCK" ${m[1]}${m[2]}`) !== "ask") unasked.push(`${name}: ${m[1]}`);
      }
    }
    check("chaque commande de l'horloge qu'une skill ecrit par une variable, et qui la change, pose la question", seen >= 10 && unasked.length === 0, `${seen} lues ; sans question : ${unasked.join(", ")}`);
    // README: its table names every verb of the clock's facade the guard asks about, in both
    // languages. A verb added to the guard's list and left out of the table fails here.
    {
      const rowsOf = (file) => lire(file).split("\n").filter((l) => l.startsWith("| `clock/clock.mjs`")).join("\n");
      const unnamed = [...CLOCK_CHANGES].flatMap((v) => ["README.md", "README.fr.md"].filter((f) => !rowsOf(f).includes(`\`${v}\``)).map((f) => `${v} (${f})`));
      check("README : chaque verbe de l'horloge que le garde-fou soumet a une question est nomme dans son tableau, dans les deux langues", CLOCK_CHANGES.size >= 14 && unnamed.length === 0, unnamed.join(", "));
    }
    // README: a watch put on the clock, or a change of who hears it, asks; reading where the watch
    // stands and running it once pass.
    const watchRow = lire("README.md").split("\n").find((l) => l.startsWith("| `clock/clock.mjs` `watch-setup`")) ?? "";
    check(
      "README : poser un veilleur sur l'horloge, ou changer qui en est prevenu, pose la question ; le lire et le lancer une fois passent",
      /`watch-notify`/.test(watchRow) &&
        /\*\*confirmation\*\*/.test(watchRow) &&
        lire("README.fr.md").includes("| `clock/clock.mjs` `watch-setup` (sans `--dry-run`), `watch-notify` | **confirmation** |") &&
        said("node scripts/clock/clock.mjs watch-setup") === "ask" &&
        said("node scripts/clock/clock.mjs watch-setup --dry-run") === "pass" &&
        said("node scripts/clock/clock.mjs watch-notify") === "ask" &&
        said("node scripts/clock/clock.mjs watch-notify --dry-run") === "ask" &&
        said("node scripts/clock/clock.mjs watch-status") === "pass" &&
        said("node scripts/clock/clock.mjs watch-run") === "pass",
    );
  }
  {
    // "A flag that spares a question spares it only when the command reads it as that flag."
    const { decide } = await import(pathToFileURL(join(ROOT, "hooks/rules.mjs")).href);
    const said = (line) => decide(line)?.decision ?? "pass";
    check(
      "SECURITY.md : l'adresse d'une API rangee dans une variable est lue a travers elle (3.4.11)",
      /An API's\s+address kept in a variable is read through it/.test(securite) &&
        said('CF="https://api.cloudflare.com/client/v4"; curl -s -X DELETE "$CF/zones/z/dns_records/r"') === "ask" &&
        said('CF="https://api.cloudflare.com/client/v4"\ncurl -s -X DELETE "$CF/zones/z/dns_records/r"') === "ask" &&
        said('CF="https://api.cloudflare.com/client/v4"; curl -s "$CF/zones?name=example.fr"') === "pass",
    );
    check(
      "SECURITY.md : l'adresse batie sur une variable dans la configuration que curl lit sur son entree standard est lue a travers elle (3.4.13)",
      /inside\s+a\s+config\s+curl\s+reads\s+from\s+its\s+standard\s+input/.test(securite) &&
        said('CF=https://api.cloudflare.com/client/v4; echo "url = \\"$CF/zones/z/dns_records/r\\"" | curl -s -X DELETE -K -') === "ask" &&
        // A long word read through the same variable earlier on the line no longer hides it (3.4.15).
        said(`CF=https://api.cloudflare.com/client/v4; L="${"x".repeat(40)}$CF"; echo "url = \\"$CF/zones/z/dns_records/r\\"" | curl -s -X DELETE -K -`) === "ask" &&
        said('CF=https://api.cloudflare.com/client/v4; echo "url = \\"$CF/zones?name=example.fr\\"" | curl -s -K -') === "pass",
    );
    check(
      "SECURITY.md : le corps d'une fonction ecrite sur une ligne est lu comme un bloc, appelee ou non (3.4.13)",
      /A\s+function's\s+body\s+is\s+read\s+like\s+a\s+block/.test(securite) &&
        said("f() { git push --force origin main; }; f") === "ask" &&
        said("function f { git push --force origin main; }; f") === "ask" &&
        said("f() ( git push --force origin main ); f") === "ask" &&
        said("f() { git add -A; }") === "deny" &&
        said("f() { git status; }; f") === "pass",
    );
    check(
      "SECURITY.md : les mots d'une commande ranges dans une variable que la ligne pose sont lus comme le shell les ecrit (3.4.14)",
      /A\s+command's\s+own\s+words\s+kept\s+in\s+a\s+variable\s+the\s+line\s+sets/.test(securite) &&
        said("G=git; $G push --force origin main") === "ask" &&
        said("X=push; git $X --force origin main") === "ask" &&
        said('C="git push --force origin main"; $C') === "ask" &&
        said("A=-A; git add $A") === "deny" &&
        said('C="add -A"; git $C') === "deny" &&
        said("G=git; $G status") === "pass",
    );
    check(
      "SECURITY.md : le corps d'un heredoc au delimiteur entre guillemets est lu tel qu'il est ecrit, sans les variables de la ligne (3.4.14)",
      /The\s+body\s+of\s+a\s+heredoc\s+whose\s+delimiter\s+is\s+quoted\s+\(`<<'EOF'`\)\s+is\s+read\s+as\s+written/.test(securite) &&
        said('CF=https://api.cloudflare.com/client/v4\ncurl -s -K - <<\'EOF\'\nrequest = "DELETE"\nurl = "$CF/zones/z/dns_records/r"\nEOF') === "pass" &&
        said('CF=https://api.cloudflare.com/client/v4\ncurl -s -K - <<EOF\nrequest = "DELETE"\nurl = "$CF/zones/z/dns_records/r"\nEOF') === "ask",
    );
    check(
      "SECURITY.md : un drapeau qui epargne une question ne l'epargne que si la commande le lit comme ce drapeau",
      /spares it only when the command reads it as that flag/.test(securite) &&
        said("git push --dry-run origin main") === "pass" &&
        said("git push origin main --dry-run") === "pass" &&
        said("git push --dry-run --no-dry-run origin main") === "ask" &&
        said("git push --repo --dry-run origin main") === "ask" &&
        said('git push -o "x --dry-run y" origin main') === "ask" &&
        said("git push origin main main:x--dry-run") === "ask" &&
        said("git push --dry-run$(echo x) origin main") === "ask" &&
        said("node scripts/clock/clock.mjs update --dry-run") === "pass" &&
        said('node scripts/clock/clock.mjs update --project-dir "x --dry-run y"') === "ask" &&
        said("node scripts/host/host.mjs deploy --ref f --environment preview") === "pass" &&
        said("node scripts/host/host.mjs deploy --environment=preview --ref main") === "ask",
    );
    // The plugin's own scripts hold their side of it: a flag is never another flag's value.
    const loose = ["scripts/clock/clock.mjs", "scripts/host/host.mjs", "scripts/clock/schedule-route.mjs"].filter((f) => !(/takes a value, and/.test(lire(f)) && /takes no value/.test(lire(f)) && /a flag and its value are two words/.test(lire(f))));
    check("les scripts du plugin refusent un drapeau donne en valeur d'un autre, ou ecrit avec =", loose.length === 0, loose.join(", "));
  }
  {
    // "A word is read as the shell hands it over [...] and git's own options the way git reads
    // them: by any unambiguous prefix, wherever they stand among the options."
    const { decide } = await import(pathToFileURL(join(ROOT, "hooks/rules.mjs")).href);
    const said = (line) => decide(line)?.decision ?? "pass";
    check(
      "SECURITY.md : un mot est lu comme le shell le remet, quels que soient ses guillemets",
      /A word is read as the shell hands it over/.test(securite) &&
        said('git "push" origin main') === "ask" &&
        said("git add '-A'") === "deny" &&
        said("git add \\-A") === "deny" &&
        said("git $'push' origin main") === "ask" &&
        said('git commit -m "-a"') === "pass" &&
        said("echo 'git push'") === "pass",
    );
    check(
      "SECURITY.md : une option de git est lue comme git la lit, par son prefixe et ou qu'elle soit parmi les options",
      /by any unambiguous prefix/.test(securite) &&
        said("git add --al") === "deny" &&
        said("git reset --har") === "ask" &&
        said("git clean --forc") === "ask" &&
        said("git reset HEAD~1 --hard") === "ask" &&
        said("git commit -m x -a") === "deny" &&
        said("git clean . -f") === "ask" &&
        said("git commit -m -a") === "pass" &&
        said("git add -- -A") === "pass" &&
        said("git reset --soft HEAD~1") === "pass",
    );
  }
  check("la cle de l'accord est lue sans tenir compte de la casse", /hypervibe\\\.hooks\\b\/i/.test(r));
  check("aucun script ne dicte la commande de l'accord dans un rapport", !/git config hypervibe\.hooks true/.test(lire("scripts/check-deps.mjs")));
}

// ── La page dit ce qu'elle promet (garde contre une page videe) ──────
{
  const attendus = [
    "Fail-open",
    "SHA-256",
    "settings.json",
    "context7",
  ];
  // `allowed-tools` a ete retire de la page : 33 des 40 skills internes le
  // declarent, et 6 des 44 publiques. La phrase se lisait comme une regle
  // generale, elle n'en etait pas une. Le controle qui tient, lui, reste :
  // le plugin n'ecrit jamais dans settings.json.
  const absents = attendus.filter((m) => !securite.includes(m));
  check(
    "SECURITY.md mentionne toujours les mecanismes verifies ici",
    absents.length === 0,
    absents.join(", "),
  );
  check(
    "SECURITY.md enonce la limite de l'empreinte (meme origine)",
    /not that the site is honest|pas que le site/i.test(securite) ||
      /transfer was intact/.test(securite),
  );
}

// A guard table is read by people deciding what to trust: a row cut off from its table shows as
// raw text with pipes, and a promise nobody can read is no promise. Both Enterprise READMEs had the
// paragraph on how rules read a command sitting between two halves of the table (23/09/2026).
{
  const orphelines = [];
  for (const nom of ["README.fr.md", "README.md"]) {
    if (!existsSync(join(ROOT, nom))) continue;
    const lignes = lire(nom).replace(/\r\n/g, "\n").split("\n");
    let bloc = false;
    let tableau = false;
    lignes.forEach((l, i) => {
      if (/^\s*```/.test(l)) bloc = !bloc;
      if (bloc || !l.startsWith("|")) {
        tableau = false;
        return;
      }
      if (!tableau && /^\|\s*:?-{3,}/.test(lignes[i + 1] ?? "")) tableau = true;
      if (!tableau) orphelines.push(`${nom}:${i + 1}`);
    });
  }
  check("chaque ligne de tableau des README appartient a un tableau (en-tete et separateur)", orphelines.length === 0, orphelines.join(", "));
}

console.log("\n── SECURITY.md : un secret ecrit par le plugin passe sur l'entree standard ──");
check(
  "la page le dit",
  /never on a command line/.test(securite) && /standard\s+input/.test(securite),
);

console.log("\n── Aucun secret par la conversation ni en argument dans les commandes des skills (3.3.4) ──");
{
  const dir = join(ROOT, "skills");
  const blocs = (texte) => [...texte.replace(/\r\n/g, "\n").matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]).join("\n");
  // Des noms qui ne sont pas des secrets : identifiants et adresses publiques.
  const PUBLIC = /^(?:VERCEL_ORG_ID|VERCEL_PROJECT_ID|CRON_APP_URL|NEXT_PUBLIC_[A-Z0-9_]+)$/;
  const fautes = [];
  for (const nom of readdirSync(dir)) {
    const f = join(dir, nom, "SKILL.md");
    if (!existsSync(f)) continue;
    const texte = readFileSync(f, "utf8");
    const code = blocs(texte);
    for (const m of code.matchAll(/gh secret set\s+([A-Z0-9_]+)[^\n]*--body/g)) if (!PUBLIC.test(m[1])) fautes.push(`${nom} : gh secret set ${m[1]} --body`);
    if (/-f\s+"?value="?\$/.test(code)) fautes.push(`${nom} : gh workflow run -f value=$…`);
    if (/echo\s+"<[A-Z0-9_]*(?:SECRET|KEY|TOKEN|PASSWORD)[A-Z0-9_]*>"/.test(code)) fautes.push(`${nom} : echo "<secret>" |`);
    if (/Bearer <[A-Z0-9_]*(?:SECRET|KEY|TOKEN)[A-Z0-9_]*>/.test(code)) fautes.push(`${nom} : Bearer <secret> en argument de curl`);
    // Une valeur recopiee par Claude dans les donnees de printf, dans un bloc comme dans un texte
    // que la skill ecrit dans un projet (3.3.4).
    if (/printf\s+'%s'\s+["']<[^"'<>]+>["']/.test(texte)) fautes.push(`${nom} : printf '%s' "<valeur>" fait recopier la valeur par Claude`);
    // Une valeur du coffre envoyee en tube sans etre verifiee : coffre ferme, la commande suivante
    // recoit une valeur vide (3.3.4).
    if (/vault\.mjs"?\s+get\s+[A-Z0-9_]+\s+[a-z0-9_]+\s*\|/.test(code)) fautes.push(`${nom} : valeur du coffre en tube sans verification`);
    // Une valeur recopiee par Claude dans la liste des variables a pousser.
    for (const m of texte.matchAll(/^\s*- `([A-Z0-9_]*(?:SECRET|PRIVATE|PASSWORD)[A-Z0-9_]*)=<[^>`]+>`/gm)) if (!PUBLIC.test(m[1])) fautes.push(`${nom} : ${m[1]}=<valeur> passe par la conversation`);
    if (/Send me (?:the Client ID and the Client Secret|these two values)|Colle-moi le Client ID et le Client Secret/.test(texte)) fautes.push(`${nom} : le secret OAuth demande dans la conversation`);
  }
  check("aucune commande de skill ne met un secret en argument ni ne le fait passer par la conversation", fautes.length === 0, fautes.join(" | "));
}

// Une valeur relue (.env ou coffre) puis ECRITE quelque part (un secret de depot ou de Worker, le
// .env et l'hebergeur, le coffre) doit arreter sa commande quand rien n'est revenu : sans garde,
// la commande suivante ecrivait une valeur vide (3.3.4 : le coffre et un Worker par
// /rotate-secret, les depots de l'organisation par /rotate-tokens).
function relecturesNonVerifiees(nom, texte) {
  const fautes = [];
  for (const m of texte.replace(/\r\n/g, "\n").matchAll(/```bash\n([\s\S]*?)```/g)) {
    const lignes = m[1].replace(/\\\n\s*/g, " ").split("\n");
    const ecrit = /secret (?:set|put)|push-env-vars|putItem/.test(m[1]);
    for (const [i, l] of lignes.entries()) {
      const lu = /(?:^|\s)(?:export\s+)?([A-Z_][A-Z0-9_]*)=\$\(node\s[^)]*(?:env-value\.mjs|vault\.mjs"?\s+get)[^)]*\)(.*)$/.exec(l);
      if (!lu || /\|\||&&/.test(lu[2]) || !ecrit) continue;
      if (lignes.slice(i + 1).some((x) => x.includes(`"$${lu[1]}"`))) fautes.push(`${nom} : ${lu[1]} relue puis ecrite sans verification`);
    }
  }
  return fautes;
}

console.log("\n── Une valeur relue puis ecrite s'arrete quand rien n'est revenu (3.3.4) ──");
{
  const dir = join(ROOT, "skills");
  const fautes = [];
  for (const nom of readdirSync(dir)) {
    const f = join(dir, nom, "SKILL.md");
    if (existsSync(f)) fautes.push(...relecturesNonVerifiees(nom, readFileSync(f, "utf8")));
  }
  check("aucune valeur relue du .env ou du coffre n'est ecrite sans verification", fautes.length === 0, fautes.join(" | "));
}

console.log("\n── Le coffre refuse une valeur vide, avant meme de s'ouvrir (3.3.4) ──");
{
  const { spawnSync: lancer } = await import("node:child_process");
  const { tmpdir: temporaire } = await import("node:os");
  const { mkdtempSync: dossier, rmSync: effacer } = await import("node:fs");
  const { pathToFileURL: versUrl } = await import("node:url");
  // Un dossier personnel neuf : aucune session du vrai coffre n'y est joignable, meme si le refus
  // venait a disparaitre.
  const maison = dossier(join(temporaire(), "hv-put-vide-"));
  const vault = versUrl(join(ROOT, "scripts", "vault", "vault.mjs")).href;
  const essai = `import { putItem } from ${JSON.stringify(vault)};
try { putItem("RECETTE_VIDE", [{ name: "api_key", value: "  ", type: "secret" }]); console.log(JSON.stringify({ ecrit: true })); }
catch (e) { console.log(JSON.stringify({ code: e.code, message: e.message })); }`;
  const r = lancer(process.execPath, ["--input-type=module", "-e", essai], { encoding: "utf8", env: { ...process.env, HOME: maison, USERPROFILE: maison, BW_SESSION: "" } });
  effacer(maison, { recursive: true, force: true });
  let sortie = null;
  try {
    sortie = JSON.parse(r.stdout.trim().split("\n").pop());
  } catch {
    sortie = null;
  }
  check("putItem refuse une valeur vide avant d'ouvrir le coffre, et nomme le champ", sortie?.code === 1 && /api_key/.test(sortie?.message ?? "") && /empty value/.test(sortie?.message ?? ""), r.stdout + r.stderr);
}

// Une cle ne passe jamais en argument d'un programme : n'importe quel programme de la machine la lit.
// Jusqu'en 3.3.5, check-deps.mjs la passait a curl, et setup-agent.mjs a curl par un shell. Jusqu'en
// 3.3.6, les commandes des skills la donnaient a curl par une variable du shell (-H "... $TOK"), que
// le shell remplace AVANT de lancer curl : la regle ne lisait que les scripts, et que ${...} (revue
// externe, 3.3.6). La forme juste donne la cle a curl sur son entree standard :
// printf 'header = "Authorization: Bearer %s"\n' "$TOK" | curl --config - ...
console.log("\n── Aucune cle en argument de curl, de wget ou du CLI Vercel, nulle part (3.3.7) ──");
{
  // `consumer` : la cle de consommateur d'OVH partait dans un en-tete X-Ovh-Consumer, qu'aucun
  // des autres mots ne nommait (revue de la 3.4.10).
  const CLE = /auth|key|token|secret|pass|cookie|consumer/i;
  const REMPLACE = /\$(?:\{|\(|[A-Za-z_])/;
  // Les mots d'une commande, guillemets compris.
  const mots = (ligne) => [...ligne.matchAll(/(?:"(?:[^"\\]|\\.)*"|'[^']*'|\\.|[^\s"'\\])+/g)].map((m) => m[0]);
  // Une valeur que le shell remplace : entre apostrophes rien, sauf le ${{ }} qu'un workflow
  // remplace avant le shell.
  const remplacee = (brut) => (/^'[^']*'$/.test(brut) ? /\$\{\{/.test(brut) : REMPLACE.test(brut));
  const nu = (brut) => brut.replace(/^["']|["']$/g, "");
  const fautive = (commande) => {
    const liste = mots(commande);
    const raisons = [];
    const curl = liste.findIndex((m) => /(?:^|[/(])(?:curl|wget)(?:\.exe)?$/.test(m));
    if (curl >= 0) {
      for (let i = curl + 1; i < liste.length; i += 1) {
        const m = liste[i];
        // Une option qui prend sa valeur dans le mot suivant ou apres =, groupee ou non.
        const longue = /^--(header|user|data(?:-raw|-binary|-urlencode)?|form(?:-string)?)(?:=(.*))?$/.exec(m);
        const courte = /^-[A-Za-z]*([HudF])$/.exec(m);
        if (!longue && !courte) {
          if (/[?&](?:key|api_?key|apikey|token|access_token|secret)=[^&\s"']*\$/i.test(m) && remplacee(m)) raisons.push("cle dans l'adresse");
          continue;
        }
        const genre = longue ? longue[1] : { H: "header", u: "user", d: "data", F: "form" }[courte[1]];
        const valeur = longue?.[2] ?? liste[++i] ?? "";
        if (!remplacee(valeur)) continue;
        const texte = nu(valeur);
        if (genre === "header" && CLE.test(texte.split(":")[0])) raisons.push("en-tete de cle");
        else if (genre === "user") raisons.push("-u");
        else if (/^(?:data|form)/.test(genre) && CLE.test(texte.split("=")[0])) raisons.push("cle dans le corps");
      }
    }
    const vercel = liste.findIndex((m) => /(?:^|[/(])vercel$/.test(m));
    if (vercel >= 0) {
      for (let i = vercel + 1; i < liste.length; i += 1) {
        const m = /^(?:--token|-t)(?:=(.*))?$/.exec(liste[i]);
        if (m && remplacee(m[1] ?? liste[i + 1] ?? "")) raisons.push("--token du CLI Vercel");
      }
    }
    return raisons;
  };

  // La regle se prouve d'abord sur les formes connues, dans les deux sens.
  const temoins = [
    ['curl -s -H "Authorization: Bearer $CFTOK" https://api.cloudflare.com/client/v4/user', true],
    ['curl -sH "api-key: ${BREVO_API_KEY}" https://api.brevo.com/v3/account', true],
    ['ZONE=$(curl -s -H "Authorization: Bearer $(node vault.mjs get CLOUDFLARE api_token)" https://api.cloudflare.com/client/v4/zones)', true],
    ['RESP=$(curl -s "https://api.namecheap.com/xml.response?ApiUser=$U&ApiKey=$NAMECHEAP_API_KEY")', true],
    ['curl -s -G --data-urlencode "ApiKey=$NAMECHEAP_API_KEY" https://api.namecheap.com/xml.response', true],
    ['curl -u "$USER:$PASS" https://exemple.fr', true],
    ['curl -s -X POST https://api.porkbun.com/api/json/v3/ping -d "{\\"apikey\\":\\"$PORKBUN_API_KEY\\"}"', true],
    ["printf '{\"apikey\":\"%s\"}' \"$PORKBUN_API_KEY\" | curl -s -X POST https://api.porkbun.com/api/json/v3/ping --data-binary @-", false],
    ["run: vercel deploy --prod --token=${{ secrets.VERCEL_TOKEN }} --yes", true],
    ["url=$(vercel deploy --token=${{ secrets.VERCEL_TOKEN }} --yes)", true],
    ['npx vercel pull --yes --token="$VERCEL_TOKEN"', true],
    ["printf 'header = \"Authorization: Bearer %s\"\\n' \"$CFTOK\" | curl -s --config - https://api.cloudflare.com/client/v4/user", false],
    ["printf 'data-urlencode = \"ApiKey=%s\"\\n' \"$K\" | curl -s -G --config - --data-urlencode \"ApiUser=$U\" https://api.namecheap.com/xml.response", false],
    ['curl -s -H "Content-Type: application/json" -d "{\\"zone\\":\\"$ZONE_ID\\"}" "https://api.cloudflare.com/client/v4/zones/$ZONE_ID"', false],
    ["curl -s -H 'Authorization: Bearer $LITTERAL' https://exemple.fr", false],
    ["npx vercel deploy --prod --yes", false],
  ];
  const ratees = temoins.filter(([c, attendu]) => (fautive(c).length > 0) !== attendu).map(([c]) => c);
  check("la regle reconnait les formes connues, et laisse passer la bonne", ratees.length === 0, ratees.join(" | "));

  // Une chaine entre guillemets doubles laissee ouverte en fin de ligne (hors apostrophes) : la
  // commande continue a la ligne suivante, comme un corps JSON ecrit sur plusieurs lignes.
  const ouverte = (s) => {
    let double = false;
    let simple = false;
    for (let i = 0; i < s.length; i += 1) {
      const c = s[i];
      if (c === "\\" && !simple) i += 1;
      else if (c === "'" && !double) simple = !simple;
      else if (c === '"' && !simple) double = !double;
    }
    return double;
  };
  const fautes = [];
  const parcourir = (dir) => {
    for (const nom of readdirSync(dir)) {
      if (nom === "node_modules" || nom === ".git") continue;
      const p = join(dir, nom);
      const rel = relative(ROOT, p).split("\\").join("/");
      if (rel === "tests" || rel === "tests") continue;
      if (statSync(p).isDirectory()) parcourir(p);
      else if (/\.(?:md|mjs|js|cjs|ts|tsx|sh|ya?ml|toml|json|txt)$/.test(nom)) {
        const lignes = readFileSync(p, "utf8").split(/\r?\n/);
        for (let n = 0; n < lignes.length; n += 1) {
          // Une commande entiere : les lignes continuees par une barre oblique inverse sont jointes,
          // comme celles d'une chaine ouverte sur une ligne de curl ou de wget.
          let commande = lignes[n];
          const debut = n;
          while (n + 1 < lignes.length && n - debut < 40) {
            if (/\\$/.test(commande)) commande = commande.slice(0, -1) + " " + lignes[++n].trim();
            else if (/\b(?:curl|wget)\b/.test(commande) && ouverte(commande)) commande += " " + lignes[++n].trim();
            else break;
          }
          const raisons = fautive(commande);
          // Dans le code, une commande construite par un gabarit JavaScript.
          if (p.endsWith(".mjs") && /\b(?:curl|wget)\b.*(?:Bearer|Authorization|api-key|X-Auth).*\$(?:\{|[A-Za-z_])/i.test(commande)) raisons.push("gabarit JavaScript");
          if (raisons.length) fautes.push(rel + ":" + (debut + 1) + " (" + [...new Set(raisons)].join(", ") + ")");
        }
      }
    }
  };
  parcourir(ROOT);
  check("aucune commande du harnais (skills, scripts, gabarits) ne met une cle en argument de curl, de wget ou du CLI Vercel", fautes.length === 0, fautes.join(" | "));
}

// Lot 7, 4e: the forge's gestures through its facade. The guard's list is the rule (FORGE_CHANGES):
// each one asks, the README's table names each one in both languages, and what the table says
// passes, passes.
{
  const { decide, FORGE_CHANGES } = await import(pathToFileURL(join(ROOT, "hooks/rules.mjs")).href);
  const said = (line) => decide(line)?.decision ?? "pass";
  const unasked = [...FORGE_CHANGES].filter((v) => said(`node scripts/forge/forge.mjs ${v} --repo site`) !== "ask");
  const rowsOf = (file) => lire(file).split("\n").filter((l) => l.startsWith("| `forge.mjs`")).join("\n");
  const unnamed = [...FORGE_CHANGES].flatMap((v) => ["README.md", "README.fr.md"].filter((f) => !rowsOf(f).includes(`\`${v}\``)).map((f) => `${v} (${f})`));
  check(
    "README : chaque geste de la facade de la forge que le garde-fou soumet a une question y est nomme, dans les deux langues, et la pose bien",
    FORGE_CHANGES.size >= 10 && unasked.length === 0 && unnamed.length === 0,
    [...unasked, ...unnamed].join(", "),
  );
  // Both ways: a verb the table names is one the guard asks about.
  const extra = ["README.md", "README.fr.md"].flatMap((f) => [...(rowsOf(f).split("|")[1] ?? "").matchAll(/`([a-z-]+)`/g)].map((m) => m[1]).filter((v) => !FORGE_CHANGES.has(v)).map((v) => `${v} (${f})`));
  check("... et la table n'en nomme aucun que la liste du garde-fou ignore", extra.length === 0, extra.join(", "));
  // The net: a verb added to the list asks, even before it has a message of its own.
  FORGE_CHANGES.add("geste-de-recette");
  const net = said("node scripts/forge/forge.mjs geste-de-recette --repo site");
  FORGE_CHANGES.delete("geste-de-recette");
  check("... et un geste ajoute a la liste pose la question avant meme d'avoir son propre message", net === "ask", net);
  const free = ["status", "repository --repo site", "secrets --repo site", "set-secret --repo site --name CLE", "invite --login bob", "invite-member --login bob", "create-branch --repo site --name collab/bob", "clone --repo site --to /tmp/copie"];
  const asked = free.filter((f) => said(`node scripts/forge/forge.mjs ${f}`) !== "pass");
  check("... et ce que la table dit passer passe : les lectures, une invitation, une branche creee, un secret pose", asked.length === 0, asked.join(", "));
}

{
  // Les sous-skills de registraire ne font jamais coller une cle dans la conversation : la fenetre
  // masquee la recoit (revue de la 3.4.10 : quatre sous-skills disaient « donnez-les-moi » juste
  // avant d'affirmer que rien ne passait par la conversation). Une capture d'ecran demandee n'est
  // pas une cle.
  const DEMANDE = /\b(?:give (?:me|them to me|it to me)|send (?:me|them to me|it to me)|paste (?:it|them) here|donne-(?:moi|les|le|la)\b|colle-(?:le|les|la) ici|envoie-(?:moi|les|le|la)\b)/i;
  const demande = (ligne) => DEMANDE.test(ligne) && !/capture|screenshot|\bnever\b|\bjamais\b/i.test(ligne);
  const fautes = [];
  // Depuis le lot 8, plus de sous-skill par registraire : les procedures de cles vivent dans les fiches
  // des modules (registraires et expediteurs), que Claude lit et montre. La boucle tournait sur des
  // dossiers `_dns-*` disparus, et passait sur rien (revue finale 7.12) : une liste vide echoue.
  const fiches = ["registrar", "email"].flatMap((capacite) => {
    const dossier = join(ROOT, "scripts", capacite, "providers");
    return readdirSync(dossier).map((p) => join(dossier, p, "SETUP.md")).filter((f) => existsSync(f));
  });
  for (const fiche of fiches) {
    readFileSync(fiche, "utf8")
      .split("\n")
      .forEach((ligne, i) => {
        if (demande(ligne)) fautes.push(`${relative(ROOT, fiche).replace(/\\/g, "/")}:${i + 1}`);
      });
  }
  check(`aucune fiche de registraire ni d'expediteur ne fait coller une cle dans la conversation (${fiches.length} fiches lues)`, fiches.length >= 10 && fautes.length === 0, fautes.join(", "));
  const temoins = ["> Then give me:", "> Give me the 2 values (API Key + Secret).", "> 7. Give them to me.", "> Donne-moi ensuite :", "> 9. Colle-le ici, je l'enregistre proprement.", "> 7. Donne-les moi."];
  check("... ce controle reconnait les formules de la 3.4.10", temoins.every(demande));
  check("... et laisse passer une capture d'ecran demandee", !demande("> Dis-moi quand c'est fait (et envoie-moi une capture si un ecran ne ressemble pas)"));
}

check(
  "SECURITY.md dit que le garde-fou demande avant un changement chez un registraire, et la regle existe (3.4.11)",
  /a change of a domain at its registrar/.test(securite.replace(/\s+/g, " ")) && /export const REGISTRAR_APIS/.test(lire("hooks/rules.mjs")) && /registrarChange\(\w+, parts, index(?:, vars)?\)/.test(lire("hooks/rules.mjs")),
);

// Lot 8, step 1: a domain's gestures through its facades (rule 9 quater of the guard). Its lists are
// the rule: at the registrar every verb but the reads asks, in the zone what removes asks; the
// README's table names them, in both languages.
{
  const { decide, REGISTRAR_READS, DNS_REMOVES } = await import(pathToFileURL(join(ROOT, "hooks/rules.mjs")).href);
  const said = (line) => decide(line)?.decision ?? "pass";
  const notAsked = ["set-name-servers example.fr a.ns.test b.ns.test", "put-record example.fr", "delete-record example.fr r1"].filter((v) => said(`node scripts/registrar/registrar.mjs ${v}`) !== "ask");
  const readsAsked = [...REGISTRAR_READS].filter((v) => said(`node scripts/registrar/registrar.mjs ${v} example.fr`) !== "pass");
  const removesFree = [...DNS_REMOVES].filter((v) => said(`node scripts/dns/dns.mjs ${v} example.fr x`) !== "ask");
  const replace = said("node scripts/dns/dns.mjs put example.fr --replace") === "ask" && said("node scripts/dns/dns.mjs forwarding catch-all example.fr --off") === "ask" ? "ask" : "pass";
  const addsAsked = ["records example.fr", "put example.fr", "carry example.fr --copy", "forwarding enable example.fr", "cut app.example.fr"].filter((v) => said(`node scripts/dns/dns.mjs ${v}`) !== "pass");
  check(
    "le garde-fou demande pour les changements d'un domaine par ses facades, et laisse passer ses lectures et ses ajouts",
    REGISTRAR_READS.size >= 5 && notAsked.length === 0 && readsAsked.length === 0 && removesFree.length === 0 && replace === "ask" && addsAsked.length === 0,
    [...notAsked, ...readsAsked, ...removesFree, ...addsAsked, replace].join(", "),
  );
  const rows = (file) => lire(file).split("\n").filter((l) => /^\| `(?:registrar|dns)\.mjs`/.test(l)).join("\n");
  const unnamed = ["README.md", "README.fr.md"].filter((f) => !["`set-name-servers`", "`put-record`", "`delete-record`", "`delete-zone`", "`remove-route`", "`forwarding catch-all --off`", "`put --replace`"].every((w) => rows(f).includes(w)));
  check("... et le README le dit, dans les deux langues", unnamed.length === 0, unnamed.join(", "));
}

// Lot 8, step 3: a GET that acts. At LWS, reading a domain's transfer code mails it to the owner:
// the guard asks before it, a plain read of the domain still passes, and the README says it, in
// both languages.
{
  const { decide } = await import(pathToFileURL(join(ROOT, "hooks/rules.mjs")).href);
  const said = (line) => decide(line)?.decision ?? "pass";
  const authcode = said('curl -s "https://api.lws.net/v1/domain/example.fr/authcode"');
  const plain = said('curl -s "https://api.lws.net/v1/domain/example.fr"');
  const silent = ["README.md", "README.fr.md"].filter((f) => !lire(f).split("\n").some((l) => /\bLWS\b/.test(l) && l.includes("`/authcode`")));
  check(
    "le garde-fou demande avant de lire le code de transfert d'un domaine chez LWS, laisse passer la lecture du domaine, et le README le dit, dans les deux langues",
    authcode === "ask" && plain === "pass" && silent.length === 0,
    [authcode, plain, ...silent].join(", "),
  );
}

// Lot 8, step 4: a project's sending, through its facade. Revoking or rotating a project's key, and
// relaxing decision D1, ask; reading, adding a sending domain, publishing its records, making and
// filing a project's key pass; the README says it, in both languages.
{
  const { decide, EMAIL_ASKS } = await import(pathToFileURL(join(ROOT, "hooks/rules.mjs")).href);
  const said = (line) => decide(line)?.decision ?? "pass";
  const notAsked = [...EMAIL_ASKS].filter((v) => said(`node scripts/email/email.mjs ${v} boutique`) !== "ask");
  const asked = ["project-key boutique", "project-keys", "relaxation", "add-domain example.fr", "publish-records example.fr"].filter((v) => said(`node scripts/email/email.mjs ${v}`) !== "pass");
  const rows = (file) => lire(file).split("\n").filter((l) => /^\| `email\.mjs`/.test(l)).join("\n");
  const unnamed = ["README.md", "README.fr.md"].filter((f) => ![...EMAIL_ASKS].every((v) => rows(f).includes("`" + v + "`")));
  check(
    "le garde-fou demande avant de revoquer ou remplacer la cle d'envoi d'un projet et avant l'assouplissement de D1, laisse passer le reste de la facade, et le README le dit, dans les deux langues",
    EMAIL_ASKS.size === 4 && notAsked.length === 0 && asked.length === 0 && unnamed.length === 0,
    [...notAsked, ...asked, ...unnamed].join(", "),
  );
}

// 22/11/2026 (rule 5d): any raw call to Brevo's applications asks, whatever its method, since a read
// there gives every project's sending secret in clear; the email facade's own verbs pass; the README
// says it, in both languages.
{
  const { decide, BREVO_APP_STORE } = await import(pathToFileURL(join(ROOT, "hooks/rules.mjs")).href);
  const said = (line) => decide(line)?.decision ?? "pass";
  const raw = [
    'curl -s "https://api.brevo.com/v3/app-store/apps?type=m2m"',
    'curl -s -H "api-key: $K" https://api.brevo.com/v3/app-store/apps/3f8c',
    'U=https://api.brevo.com/v3/app-store/apps; curl -s "$U"',
    "curl -s -X POST https://api.brevo.com/v3/app-store/apps/3f8c/secret/rotate",
    "wget -qO- https://api.brevo.com/v3/app-store/apps",
    'node -e "fetch(\'https://api.brevo.com/v3/app-store/apps\')"',
  ].filter((l) => said(l) !== "ask");
  const free = ['curl -s "https://api.brevo.com/v3/senders"', "node scripts/email/email.mjs project-keys --provider brevo", "grep -n app-store/apps scripts/email/providers/brevo/index.mjs"].filter((l) => said(l) !== "pass");
  const row = (file) => lire(file).split("\n").find((l) => l.startsWith("| ") && l.includes("api.brevo.com/v3/app-store/apps")) ?? "";
  const unsaid = ["README.md", "README.fr.md"].filter((f) => !/\*\*confirmation\*\*/.test(row(f)));
  check(
    "le garde-fou demande avant tout appel brut aux applications de Brevo (leur lecture rend chaque secret en clair), laisse passer la façade, et le README le dit, dans les deux langues",
    BREVO_APP_STORE instanceof RegExp && raw.length === 0 && free.length === 0 && unsaid.length === 0,
    [...raw, ...free, ...unsaid].join(", "),
  );
}

// Lot 8, step 7f: the README's row of the registrars (rule 5c) names each registrar whose module
// declares the API the guardrail watches (meta.guard), by the name its module gives, and only
// registrars this harness knows, in both languages.
{
  const dir = join(ROOT, "scripts", "registrar", "providers");
  const metas = [];
  for (const p of readdirSync(dir).filter((x) => existsSync(join(dir, x, "index.mjs"))).sort()) metas.push((await import(pathToFileURL(join(dir, p, "index.mjs")).href)).meta);
  const guarded = metas.filter((m) => (m.guard ?? []).length).map((m) => m.displayName);
  const known = new Set(metas.map((m) => m.displayName));
  const listed = (file, head) => {
    const line = lire(file).split("\n").find((l) => head.test(l)) ?? "";
    const m = /\(([^)]*)\)/.exec(line);
    return m ? m[1].split(",").map((s) => s.trim()).filter(Boolean) : [];
  };
  const problems = [];
  for (const [file, head] of [["README.md", /^\| A change at a domain's registrar \(/], ["README.fr.md", /^\| Un changement chez le registraire d['’]un domaine \(/]]) {
    const names = listed(file, head);
    if (!names.length) problems.push(`${file}: no row`);
    for (const n of guarded) if (!names.includes(n)) problems.push(`${file}: ${n} unnamed`);
    for (const n of names) if (!known.has(n)) problems.push(`${file}: ${n} is no registrar of this harness`);
  }
  check("la ligne des registraires du README nomme chaque registraire dont le module declare l'API que le garde-fou surveille, du nom que lui donne son module, et seulement des registraires du harnais, dans les deux langues (7f)", guarded.length > 0 && problems.length === 0, problems.join(", "));
}

// The 3.5.0 beta: the clock's scripts of an earlier version stay in the backup
// folders an update keeps, and deploy the old clock with the account's keys. They ask, whatever
// their flags; a script of the same name elsewhere passes.
{
  const { decide } = await import(pathToFileURL(join(ROOT, "hooks/rules.mjs")).href);
  const said = (line) => decide(line)?.decision ?? "pass";
  const old = ["ensure.mjs", "register.mjs --kind ping", "migrate-live.mjs", "worker-check.mjs --dry-run"].filter((s) => said(`node "/x/plugins/m/hypervibe-backup-3.4.28/scripts/shared-worker/${s.split(" ")[0]}" ${s.split(" ").slice(1).join(" ")}`) !== "ask");
  const elsewhere = ["scripts/setup/ensure.mjs", "tools/register.mjs"].filter((s) => said(`node ${s}`) !== "pass");
  check("le garde-fou demande avant les scripts de l'ancienne horloge (scripts/shared-worker/, gardes dans les dossiers de sauvegarde), quels que soient leurs drapeaux, et laisse passer un script du meme nom ailleurs", old.length === 0 && elsewhere.length === 0, [...old, ...elsewhere].join(", "));
}

console.log(`\n${checks - failures}/${checks} verifications`);
if (failures) {
  console.error(`${failures} ECHEC(S)`);
  process.exit(1);
}
