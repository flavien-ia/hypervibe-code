// _inventory-rules.mjs - Small rules of the inventory, kept apart so a recette can hold them
// without running a whole discovery (tests/test-delete-vault.mjs).

import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** A variable the build tooling sets by itself (the monorepo runners write theirs into the file
 *  a host's own tool pulls: TURBO_*, NX_DAEMON...) is never a service the project is connected
 *  to. NX_CLOUD_* stays: that one is an account. The variables the HOST sets itself are not
 *  judged here: its module declares them (`meta.injectedEnv`), and the inventory reads them there. */
export const isSystemVar = (name) => name.startsWith("TURBO_") || (name.startsWith("NX_") && !name.startsWith("NX_CLOUD_"));

/** A variable whose name says the project uses Stripe. */
export const isStripeVar = (name) => /^(NEXT_PUBLIC_)?STRIPE_/.test(name);

/**
 * Where the code of a project's folder stands in git (the corrective 3.4.16, reported in R5c): is
 * it a repository, what is not committed, what exists nowhere else. A folder without any cloud
 * infrastructure (an old project, a mock-up) is deleted by hand, and its code is lost with it unless
 * it lives elsewhere: the same check had been improvised twice, once where the code would have been
 * lost (hypervibe-learn, 23/10/2026). A figure git could not give is null, never 0. `run` is
 * spawnSync (a recette may pass its own).
 *
 * "Elsewhere" is asked of the remotes themselves (the corrective 3.4.17, report of
 * 25/10/2026, reported in R7c): counted against this copy's own idea of its remotes, a deleted
 * remote repository (the usual case of a folder whose cloud is gone), work put aside by `git stash`,
 * or a commit that only a tag carries, all read 0, and the verdict was "deletable without loss" for
 * code that existed nowhere else. Each remote is asked with `git ls-remote` (ten seconds at most,
 * never a prompt); one that does not answer proves nothing, and with no remote answering,
 * `unpushed` is null.
 *
 * No git command here runs a program that the repository's configuration names: the folder may
 * have been copied from anywhere, and its configuration may name any program. `status` runs with
 * the file system monitor off, no hooks, no optional lock (so no index written), the filters of the
 * repository's own configuration emptied and submodules ignored; the reads of history show no
 * signature; no pager; the remotes are asked from outside the repository, their address handed over
 * through the environment (never on a command line, where the process list shows it), with only
 * git's own transports allowed.
 */
export function localGitState(dir, run, { lsRemoteTimeout = 10000 } = {}) {
  // An empty folder of our own: the hooks' folder git is pointed to, and where the remotes are asked.
  const neutre = mkdtempSync(join(tmpdir(), "hv-git-neutre-"));
  try {
    const sure = ["--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", `core.hooksPath=${neutre}`, "-c", "core.virtualFilesystem=", "-c", "log.showSignature=false"];
    const git = (args, opts = {}) => run("git", ["-C", dir, ...sure, ...args], { encoding: "utf8", timeout: 5000, windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...opts });
    const lines = (r) => (r.status === 0 ? String(r.stdout ?? "").split(/\r?\n/).filter((l) => l.trim()) : null);
    const top = git(["rev-parse", "--show-toplevel"]);
    if (top.status !== 0) return { repo: false };
    const root = String(top.stdout ?? "").trim();

    // What is not committed. The filters the repository's own configuration defines run on every
    // file `status` reads again (a copied folder: all of them): emptied here. When the configuration
    // cannot be read, `status` does not run at all.
    const filtres = git(["config", "--show-scope", "--includes", "--name-only", "--get-regexp", "^filter\\..+\\.(clean|smudge|process)$"]);
    let uncommitted = null;
    if (filtres.status === 0 || filtres.status === 1) {
      const vides = (filtres.status === 0 ? String(filtres.stdout ?? "") : "")
        .split(/\r?\n/)
        .map((l) => l.trim().split(/\s+/))
        .filter(([portee, cle]) => cle && (portee === "local" || portee === "worktree"))
        .flatMap(([, cle]) => ["-c", `${cle}=`]);
      const status = lines(git([...vides, "status", "--porcelain", "--ignore-submodules=all"]));
      uncommitted = status === null ? null : status.length;
    }
    const upstream = git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
    const remotes = lines(git(["remote"]));

    // What each remote really holds, asked of it: a copy's own idea of its remotes dates from its
    // last fetch, and outlives the remote repository.
    const remotesAnswered = [];
    const remotesSilent = [];
    const theirs = new Set();
    for (const name of remotes ?? []) {
      const url = git(["config", "--get", `remote.${name}.url`]);
      const address = url.status === 0 ? String(url.stdout ?? "").trim() : "";
      // A helper's syntax (`<transport>::<address>`, `ext::` runs a command) is never asked.
      if (!address || /^[A-Za-z][A-Za-z0-9+.-]*::/.test(address)) {
        remotesSilent.push(name);
        continue;
      }
      const env = {
        ...process.env,
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "remote.hv-distant.url",
        GIT_CONFIG_VALUE_0: address,
        GIT_TERMINAL_PROMPT: "0",
        GIT_ASKPASS: "",
        SSH_ASKPASS: "",
        GCM_INTERACTIVE: "never",
        GIT_ALLOW_PROTOCOL: "file:git:http:https:ssh",
        GIT_CEILING_DIRECTORIES: dirname(neutre),
      };
      delete env.GIT_DIR;
      delete env.GIT_WORK_TREE;
      if (!process.env.GIT_SSH_COMMAND && !process.env.GIT_SSH) env.GIT_SSH_COMMAND = "ssh -o BatchMode=yes -o ConnectTimeout=8";
      const ls = run("git", ["--no-pager", "ls-remote", "hv-distant"], { cwd: neutre, env, encoding: "utf8", timeout: lsRemoteTimeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
      if (ls.status !== 0) {
        remotesSilent.push(name);
        continue;
      }
      remotesAnswered.push(name);
      for (const l of String(ls.stdout ?? "").split(/\r?\n/)) {
        const sha = l.trim().split(/\s+/)[0];
        if (/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sha ?? "")) theirs.add(sha);
      }
    }

    // The commits of the local branches, the tags and the HEAD that no remote that answered holds.
    // A head the copy never fetched cannot be compared: `remoteAhead` says the count may be too high.
    let unpushed = null;
    let remoteAhead = false;
    if (remotes !== null && (remotes.length === 0 || remotesAnswered.length > 0)) {
      let connus = [];
      let lu = true;
      if (theirs.size) {
        const check = git(["cat-file", "--batch-check"], { input: `${[...theirs].join("\n")}\n` });
        if (check.status === 0) {
          for (const l of String(check.stdout ?? "").split(/\r?\n/)) {
            const [sha, type] = l.trim().split(/\s+/);
            if (!sha) continue;
            if (type === "missing") remoteAhead = true;
            else connus.push(sha);
          }
        } else lu = false;
      }
      if (lu) {
        const head = git(["rev-parse", "--verify", "--quiet", "HEAD"]).status === 0 ? ["HEAD"] : [];
        const count = git(["rev-list", "--count", "--branches", "--tags", ...head, "--stdin"], { input: connus.map((s) => `^${s}\n`).join("") });
        unpushed = count.status === 0 ? Number(String(count.stdout ?? "").trim()) : null;
        if (!Number.isInteger(unpushed)) unpushed = null;
      }
    }

    // Work put aside by `git stash`: a stash is never pushed.
    const stash = git(["rev-parse", "--verify", "--quiet", "refs/stash"]);
    let stashed = null;
    if (stash.status === 1) stashed = 0;
    else if (stash.status === 0) {
      const entries = lines(git(["log", "-g", "--no-show-signature", "--format=%H", "refs/stash", "--"]));
      stashed = entries && entries.length ? entries.length : 1;
    }

    // Submodules are not looked into (their own configuration would apply): nothing is proven for them.
    const index = lines(git(["ls-files", "--stage"]));
    const submodules = index === null ? null : index.filter((l) => l.startsWith("160000 ")).length;

    // The same folder, however it is spelled: its real path (macOS's /var is /private/var), one kind
    // of separator, no trailing one, and on Windows no case.
    const norm = (p) => {
      let real = String(p);
      try {
        real = realpathSync(real);
      } catch {
        // A path that cannot be resolved is compared as written.
      }
      const flat = real.replace(/\\/g, "/").replace(/\/+$/, "");
      return process.platform === "win32" ? flat.toLowerCase() : flat;
    };
    const same = (a, b) => norm(a) === norm(b);
    return {
      repo: true,
      root,
      // The folder is only part of a larger repository: deleting it is a change in that one.
      insideLarger: !same(root, String(dir)),
      uncommitted,
      upstream: upstream.status === 0 ? String(upstream.stdout ?? "").trim() : null,
      unpushed,
      stashed,
      submodules,
      remotes: remotes ?? [],
      remotesAnswered,
      remotesSilent,
      remoteAhead,
    };
  } finally {
    rmSync(neutre, { recursive: true, force: true });
  }
}

/** The key of each forge the harness ships, as entries of the third-party services: the names
 *  and the page where a person revokes it come from the forge's module (forge.mjs forgeKeys), the
 *  words from the catalogue's template (`forgeKey`, {forge} standing for the forge's name). No
 *  forge's key is written into the catalogue by hand: a forge the harness gains is found with the
 *  others (lot 7, step 7c). No template, no entry: the variable is then listed as unclassified,
 *  never dropped. */
export function forgeKeyEntries(keys, template) {
  if (typeof template?.label !== "string" || typeof template?.instructions !== "string") return [];
  const fill = (text, name) => text.replaceAll("{forge}", name);
  return (keys ?? []).map((k) => ({
    pattern: `^(?:${k.names.join("|")})$`,
    service: k.displayName,
    label: fill(template.label, k.displayName),
    actionUrl: k.keysPage,
    instructions: fill(template.instructions, k.displayName),
  }));
}

/**
 * The Stripe section of an inventory, when it carries an error: no key, or one Stripe refuses.
 *
 * A project that has no Stripe is not a scan that failed. Without a key, the section used to
 * carry `error: "STRIPE_SECRET_KEY missing"` for EVERY project, and the skill reads an `error` as
 * "this scan could not run, tell the user": the two contradicted each other, and the reader
 * learned to pass over an `error`. The error stays only when the project references Stripe (one
 * of its variables, the package, or a webhook it declares): there, its webhooks could not be
 * listed, and the person must know. What was found is never erased: a webhook aimed at the project
 * is a reference to Stripe too.
 *
 * Changes `stripe` in place. Returns true when the section was turned into a "skipped" one.
 */
export function settleStripeWithoutKey(stripe, { hasStripeVar, dependencies, manifestKinds } = {}) {
  const usesStripe =
    hasStripeVar === true ||
    stripe.webhooksFound === true ||
    stripe.productsFound === true ||
    (Array.isArray(dependencies) && dependencies.includes("stripe")) ||
    (Array.isArray(manifestKinds) && manifestKinds.includes("stripe-webhook"));
  if (usesStripe) return false;
  delete stripe.error;
  stripe.found = false;
  stripe.webhooksFound = false;
  stripe.skipped = "project has no Stripe";
  return true;
}

/** The Stripe section, from what its API answered for the webhooks and the products (`__error` when it
 *  refused): a list that could not be read is said, never taken for an empty one. A key that Stripe
 *  refuses read as "no webhook" until 22/12/2026, and the webhooks stayed without a word.
 *  @param {(text: string) => boolean} matches  whether a webhook's address or a product's name is the project's */
export function stripeSection(webhooksData, productsData, matches) {
  const unread = [["webhooks", webhooksData], ["products", productsData]].filter(([, d]) => !Array.isArray(d?.data));
  const webhooks = (webhooksData?.data ?? []).filter((w) => matches(w.url || ""));
  const products = (productsData?.data ?? []).filter((p) => matches(p.name || ""));
  return {
    webhooksFound: webhooks.length > 0,
    webhooks: webhooks.map((w) => ({ id: w.id, url: w.url, status: w.status })),
    productsFound: products.length > 0,
    products: products.map((p) => ({ id: p.id, name: p.name, active: p.active })),
    ...(unread.length ? { error: `Stripe did not give its ${unread.map(([what, d]) => `${what} (${d?.__error ?? "no list in its answer"})`).join(" nor its ")}` } : {}),
  };
}

/** A variable whose name says the project uses Upstash (Redis over REST, or the store a host sells
 *  on top of it). */
export const isUpstashVar = (name) => /^(UPSTASH_|KV_REST_API_)/.test(name);

/** Whether the project references Upstash: one of its variables, a package of Upstash's own, or a
 *  database its manifest records. */
export function referencesUpstash({ hasUpstashVar = false, dependencies = [], manifestKinds = [] } = {}) {
  return hasUpstashVar === true || (Array.isArray(dependencies) && dependencies.some((d) => String(d).startsWith("@upstash/"))) || (Array.isArray(manifestKinds) && manifestKinds.includes("upstash-db"));
}

/** A connection that names a database in the cloud, never a local one nor a placeholder (the same
 *  patterns as the database check of check-deps.mjs): a scaffold's `postgres://postgres:...@localhost`
 *  does not tie a project to a provider. */
export function cloudConnection(url) {
  const u = String(url ?? "").trim();
  if (!u) return false;
  return ![/@localhost[:/]/i, /@127\.0\.0\.1[:/]/i, /placeholder/i, /\/\/postgres:postgres@/i, /YOUR_DB/i, /^file:/i].some((re) => re.test(u));
}

/** The error of a facade said "nothing of this key on this machine" (the harness's key readers mark
 *  it `absent`), never a key that is here and refused, a closed vault, or a failed request. */
export const noAccountHere = (e) => e?.code === 7 && e?.absent === true;

/**
 * A section whose service has no account on this machine, and that the project references in no way
 * (D5 of the pass before lot 9): nothing of the project can be there, and its error said the
 * opposite. Upstash first: its section answered "~/.upstash.json missing" on every machine without
 * an Upstash account, and section 1.1 of /delete-project (a folder with nothing in the cloud) asks
 * that no section carries an error, so most people never reached it. The same for the database, the
 * site and the storage when this machine holds none of their keys. The error stays whenever the
 * project references the service (a variable, a dependency, an entry of its manifest, a folder linked
 * to a site): there, what it holds could not be listed, and the person must know. Only "no account
 * here" is settled this way (`noAccount`, set by the section): a closed vault, a refused key or a
 * failed request stay errors.
 *
 * Changes `section` in place. Returns true when the section was turned into a "skipped" one.
 */
export function settleWithoutAccount(section, { references, skipped } = {}) {
  if (!section || section.noAccount !== true) return false;
  delete section.noAccount;
  if (references) return false;
  delete section.error;
  section.found = false;
  section.skipped = skipped;
  return true;
}

// ─── What of the project points to a service, in its folder and its workspaces ──────────────────

/** The variables that hold the connection to a database. */
const DATABASE_VARS = /^(DATABASE_URL|DATABASE_URL_UNPOOLED|DIRECT_URL|POSTGRES_URL|POSTGRES_PRISMA_URL|POSTGRES_URL_NON_POOLING|POSTGRES_URL_NO_SSL|PGHOST|PGHOST_UNPOOLED)$/;

/** The folder and its workspaces one level down (apps/*, packages/*: a monorepo keeps a site's
 *  variables, packages and link there), as {rel, abs}, at most 50 per group. */
export function projectRoots(dir) {
  const roots = [{ rel: "", abs: dir }];
  for (const group of ["apps", "packages"]) {
    let names = [];
    try {
      names = readdirSync(join(dir, group));
    } catch {
      continue;
    }
    for (const name of names.slice(0, 50)) {
      try {
        if (name !== "node_modules" && statSync(join(dir, group, name)).isDirectory()) roots.push({ rel: `${group}/${name}`, abs: join(dir, group, name) });
      } catch {
        // gone in the meantime
      }
    }
  }
  return roots;
}

const unquote = (s) => String(s ?? "").trim().replace(/^(['"])(.*)\1$/, "$2");

/**
 * What the project holds that may point to a service (the corrective 3.4.17, reported in R7c), read
 * in its folder AND its workspaces (projectRoots): the names of the variables of `.env` and
 * `.env.local` (never their values), whether one of its database connections names a database in
 * the cloud (that word only: cloudConnection, or a bare host name), the packages of each
 * package.json, and the files asked for (`files`, looked for in every root). Until then the
 * inventory read the folder's `.env` and its own package.json alone: a monorepo whose payments or
 * Upstash package lives in apps/web, or a variable kept in `.env.local`, made a section that had to
 * keep its error look like one with nothing to check. A file that is there but cannot be read is
 * listed in `unreadable`: what it says is unknown, so it counts as pointing everywhere.
 */
export function readProjectFacts(dir, { files = [] } = {}) {
  const varNames = new Set();
  const dependencies = new Set();
  const found = [];
  const unreadable = [];
  let cloudDatabase = false;
  const read = (abs, rel) => {
    if (!existsSync(abs)) return null;
    try {
      return readFileSync(abs, "utf8");
    } catch {
      unreadable.push(rel);
      return null;
    }
  };
  const roots = projectRoots(dir);
  for (const { rel, abs } of roots) {
    const at = (f) => (rel ? `${rel}/${f}` : f);
    for (const envFile of [".env", ".env.local"]) {
      const text = read(join(abs, envFile), at(envFile));
      if (text === null) continue;
      for (const line of text.split(/\r?\n/)) {
        const m = /^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=(.*)$/.exec(line);
        if (!m) continue;
        varNames.add(m[1]);
        if (!DATABASE_VARS.test(m[1])) continue;
        const value = unquote(m[2]);
        if (/:\/\//.test(value) ? cloudConnection(value) : value !== "" && !/^(localhost|127\.0\.0\.1|::1)$/i.test(value)) cloudDatabase = true;
      }
    }
    const pkg = read(join(abs, "package.json"), at("package.json"));
    if (pkg !== null) {
      try {
        const p = JSON.parse(pkg);
        for (const d of [...Object.keys(p.dependencies ?? {}), ...Object.keys(p.devDependencies ?? {})]) dependencies.add(d);
      } catch {
        unreadable.push(at("package.json"));
      }
    }
    for (const f of files) if (existsSync(join(abs, f))) found.push(at(f));
  }
  return { varNames: [...varNames], dependencies: [...dependencies], files: found, cloudDatabase, unreadable, roots: roots.map((r) => r.abs) };
}
