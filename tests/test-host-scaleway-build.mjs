#!/usr/bin/env node
// test-host-scaleway-build.mjs - A person's site built AT THE HOST and put online from the
// person's machine (scripts/host/providers/scaleway/build/, decision of 20/11/2026), end to end on
// in-memory copies of what it speaks to (fixtures/fake-scaleway-build.mjs: the Serverless Jobs
// routes, the registry's own protocol, Docker Hub; behind it the fakes of the site's APIs and of
// the account). A run PLAYS THE REAL TASK (build/task.mjs) in this process, with stand-ins for
// corepack and pnpm, and with the key its reference hands it: what the task's policy does not
// give, it is refused. Nothing reaches a real account, nothing runs Docker nor pnpm.
//
// What it holds: the declaration (meta.selfBuild, and an organisation's harness that answers as
// before); the image assembled without Docker (tar, digests, manifest); the commit's archive
// (what is committed, nothing else); the task's key (bounded, by reference, renewed); one
// deployment followed step by step to the container; a second one; a preview; a build that fails
// said with the end of its output; a build that lacks memory started again larger; the pruning;
// what a site's destruction removes; and no secret anywhere a person or a console can read.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const WORK = mkdtempSync(join(tmpdir(), "hv-host-build-"));
process.env.HYPERVIBE_STACK_HOME = join(WORK, "home");
delete process.env.HYPERVIBE_STACK_HOST;

const load = (rel) => import(pathToFileURL(join(SCRIPTS, rel)).href);
const { EXIT, assertModule } = await load("stack/contract.mjs");
const { MANAGEMENT } = await load("host/contract.mjs");
const host = await load("host/host.mjs");
const { waitDeploy, publishedBy } = await load("host/wait-deploy.mjs");
const { publish } = await load("host/publish.mjs");
const scw = await load("host/providers/scaleway/index.mjs");
const image = await load("host/providers/scaleway/build/image.mjs");
const builder = await load("host/providers/scaleway/build/builder.mjs");
const { fakeScalewayAccount } = await import(pathToFileURL(join(HERE, "fixtures", "fake-scaleway-account.mjs")).href);
const { fakeScalewayHost } = await import(pathToFileURL(join(HERE, "fixtures", "fake-scaleway-host.mjs")).href);
const { fakeScalewayBuild } = await import(pathToFileURL(join(HERE, "fixtures", "fake-scaleway-build.mjs")).href);
const TASK = join(SCRIPTS, "host", "providers", "scaleway", "build", "task.mjs");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).slice(0, 500)})` : ""}`);
}

const account = fakeScalewayAccount({ caller: { rights: ["iam", "projects"] } });
const scaleway = fakeScalewayHost({ account });
const build = fakeScalewayBuild({ account, host: scaleway, taskFile: TASK });
const KEY = { accessKeyId: account.callerKey.accessKeyId, secretKey: account.callerKey.secretAccessKey };
const OPTS = { pollSeconds: 0, retryDelays: [0], resolve: async () => [] };
const progress = [];
/** What the harness asked of the provider's Jobs API through `cli`, in order ("PATCH job-definitions/<id>"). */
const jobCalls = [];
/** Recettes of two waits on one deployment: called before a call to the Jobs API goes through. */
let beforeJobCall = null;
const logged = async (url, init = {}) => {
  if (beforeJobCall) await beforeJobCall(String(url), String(init.method ?? "GET").toUpperCase());
  const m = /\/serverless-jobs\/v1alpha2\/regions\/[^/]+\/([^?]*)/.exec(String(url));
  if (m) jobCalls.push(`${String(init.method ?? "GET").toUpperCase()} ${m[1].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "<id>")}`);
  return build.fetch(url, init);
};
const WRITES_TASK = /^(PATCH|DELETE) job-definitions\/<id>$|^POST job-definitions$|^(POST|PATCH|DELETE) secrets/;
const STARTS_RUN = /^POST job-definitions\/<id>\/start$/;
function cli(argv, { dir, stdin, ownMachine = true } = {}) {
  return host.runCli([...argv, ...(dir ? ["--project-dir", dir] : [])], {
    module: scw,
    options: OPTS,
    credential: () => KEY,
    fetchImpl: logged,
    ownMachine,
    onProgress: (line) => progress.push(line),
    ...(stdin !== undefined ? { stdin } : {}),
  });
}
const git = (dir, ...args) => {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
/** A project's folder with a repository and a first commit. */
function repository(name) {
  const dir = join(WORK, name);
  mkdirSync(join(dir, "src", "app"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, packageManager: "pnpm@11.1.1", scripts: { build: "next build" } }, null, 2));
  writeFileSync(join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  writeFileSync(join(dir, "src", "app", "page.js"), "export default function Page() { return null; }\n");
  writeFileSync(join(dir, ".gitignore"), ".env\nnode_modules\n");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "recette@example.test");
  git(dir, "config", "user.name", "Recette");
  git(dir, "config", "commit.gpgsign", "false");
  // A path of more than 260 characters is committed below: Windows' git refuses it otherwise.
  git(dir, "config", "core.longpaths", "true");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--no-verify", "-m", "first");
  return dir;
}
const commit = (dir, file, text) => {
  writeFileSync(join(dir, file), text);
  git(dir, "add", "--", file);
  git(dir, "commit", "-q", "--no-verify", "-m", `change ${file}`);
  return git(dir, "rev-parse", "HEAD");
};
const RG = "rg.fr-par.scw.cloud";
const SECRET_VALUE = "postgres://utilisateur:" + ["mo", "t-de-passe-s", "ecret"].join("") + "@hote.exemple/base";
const everySecret = () => [KEY.secretKey, SECRET_VALUE, ...[...account.keys.values()].map((k) => k.secret_key)];
const leaks = (text) => everySecret().filter((s) => s && String(text).includes(s));

try {
  // ── 0. What the module declares, and whose harness it is ───────────────────
  {
    check("the Scaleway module keeps the host contract", assertModule(scw, MANAGEMENT).length === 0, assertModule(scw, MANAGEMENT).join("; "));
    check("it still runs an image (an organisation reads meta.build), and says it builds it itself, by a task", scw.meta.build === "image" && scw.meta.selfBuild?.by === "task");
    check("... with a duration and a cost a person is told, both dated", Array.isArray(scw.meta.selfBuild.estimate?.minutes) && /minimal/.test(scw.meta.selfBuild.estimate.measured) && /EUR/.test(scw.meta.selfBuild.cost?.perBuild ?? "") && /^\d{4}-\d\d-\d\d$/.test(scw.meta.selfBuild.checked ?? ""));
    scw.configure({ credential: () => KEY, options: { ...OPTS, ownMachine: true }, projectDir: WORK, fetchImpl: build.fetch });
    const mine = scw.runtime();
    check("a person's project: no pipeline required, no Dockerfile delivered, the standalone output and the pinned pnpm kept", mine.pipelineRequired === false && mine.files.length === 0 && mine.nextConfig?.output === "standalone" && mine.pinPackageManager === true);
    check("... the Dockerfile comes back where the forge's CI builds (collaborators join: pipeline)", scw.runtime({ pipeline: true }).pipelineRequired === true && scw.runtime({ pipeline: true }).files.some((f) => f.path === "Dockerfile"));
    check("... the account's key needs the build task's right too", scw.requirements().secrets[0].rights.includes("ServerlessJobsFullAccess"));
    scw.configure({ credential: () => KEY, options: { ...OPTS, ownMachine: false }, projectDir: WORK, fetchImpl: build.fetch });
    const theirs = scw.runtime();
    check("an organisation's harness: the pipeline required, the Dockerfile delivered, the same rights as before", theirs.pipelineRequired === true && theirs.files.some((f) => f.path === "Dockerfile") && !scw.requirements().secrets[0].rights.includes("ServerlessJobsFullAccess"));
    scw.configure({ credential: () => KEY, options: { ...OPTS }, projectDir: WORK, fetchImpl: build.fetch });
    check("... and a module asked without its facade (nobody said whose harness it is) answers as an organisation's does", scw.runtime().pipelineRequired === true && !scw.requirements().secrets[0].rights.includes("ServerlessJobsFullAccess") && scw.rules().length === 0);
    check("the task's key: three permission sets, none on containers nor on the account", JSON.stringify([...builder.BUILD_PERMISSIONS].sort()) === JSON.stringify(["ContainerRegistryFullAccess", "SecretManagerReadOnly", "SecretManagerSecretAccess"]));
  }

  // ── 1. The image, without Docker: tar, digests, the commit's archive ───────
  {
    check("PAX: a record's length counts itself", image.paxRecord("mtime", "1321711775.972059463").toString("utf8") === "30 mtime=1321711775.972059463\n");
    const tree = join(WORK, "standalone");
    const long = join(tree, "node_modules", ".pnpm", `next@15.5.29_react-dom@19.1.10_react@19.1.10__react@19.1.10_${"x".repeat(40)}`, "node_modules", "next", "dist");
    mkdirSync(long, { recursive: true });
    writeFileSync(join(tree, "server.js"), "console.log(1);\n");
    writeFileSync(join(long, "bundle-with-a-long-name.js"), Buffer.alloc(700, 0x61));
    const entries = [...image.siteEntries({ standalone: tree }), { name: `app/node_modules/${"l".repeat(120)}`, type: "link", link: `../${"c".repeat(130)}`, mode: 0o777 }].sort((a, b) => (a.name < b.name ? -1 : 1));
    const file = join(WORK, "layer.tar");
    const written = image.writeLayer(entries, file, { uid: 1000, gid: 1000, mtime: 1700000000 });
    const bytes = readFileSync(file);
    const back = image.readTar(bytes);
    check("the layer's tar reads back: names (long ones by PAX), owners, contents, the link's target", back.length === entries.length && back.every((e, i) => e.name === entries[i].name && e.uid === 1000 && e.gid === 1000) && back.find((e) => e.type === "link")?.link.length === 133 && back.find((e) => e.name.endsWith("bundle-with-a-long-name.js"))?.data.length === 700, back.map((e) => e.name.slice(-30)).join(" | "));
    check("... its diff_id is the digest of the uncompressed tar, its size a multiple of 512, two empty blocks at its end", written.diffId === image.sha256(bytes) && bytes.length % 512 === 0 && bytes.subarray(-1024).every((o) => o === 0));
    const layer = image.compressLayer(file);
    check("... compressed, it carries its own digest and unpacks to the same tar", layer.digest === image.sha256(layer.bytes) && gunzipSync(layer.bytes).equals(bytes));
    const sys = spawnSync("tar", ["-tf", "layer.tar"], { encoding: "utf8", cwd: WORK });
    if (sys.status === 0) check("... and the system's tar lists the same entries", sys.stdout.split(/\r?\n/).filter(Boolean).length === entries.length);

    // The commit's archive: what `git archive` writes (a name of more than 100 bytes in the ustar
    // prefix, a longer one by PAX, git's global header), unpacked as the task unpacks it.
    const dir = repository("archive");
    const deep = join("src", "a".repeat(60), "b".repeat(60));
    const deeper = join("src", ...Array.from({ length: 6 }, (_, i) => String(i).repeat(50)));
    mkdirSync(join(dir, deep), { recursive: true });
    mkdirSync(join(dir, deeper), { recursive: true });
    writeFileSync(join(dir, deep, "page.js"), "deep\n");
    writeFileSync(join(dir, deeper, "page.js"), "deeper\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "--no-verify", "-m", "deep");
    writeFileSync(join(dir, ".env"), `DATABASE_URL=${SECRET_VALUE}\n`);
    writeFileSync(join(dir, "pas-commite.txt"), "brouillon\n");
    const src = builder.archiveCommit(dir);
    const out = join(WORK, "unpacked");
    const count = image.unpackArchive(src.bytes, out);
    check("the commit's archive: the commit's files, long paths included, unpacked whole", count.files >= 6 && readFileSync(join(out, deep, "page.js"), "utf8") === "deep\n" && readFileSync(join(out, deeper, "page.js"), "utf8") === "deeper\n" && existsSync(join(out, "package.json")), JSON.stringify(count));
    check("... never what is not committed: neither the local .env nor an untracked file", !existsSync(join(out, ".env")) && !existsSync(join(out, "pas-commite.txt")) && src.uncommitted === 1 && leaks(gunzipSync(src.bytes).toString("latin1")).length === 0);
    check("... it names its commit and its branch", src.sha === git(dir, "rev-parse", "HEAD") && src.branch === "main");
    let refused = null;
    try {
      const evil = Buffer.concat([image.tarHeader({ name: "../dehors.txt", mode: 0o644, uid: 0, gid: 0, size: 1, mtime: 0, type: "0" }), Buffer.concat([Buffer.from("x"), Buffer.alloc(511)]), Buffer.alloc(1024)]);
      image.unpackArchive((await import("node:zlib")).gzipSync(evil), join(WORK, "evil"));
    } catch (e) {
      refused = e;
    }
    check("... and an archive that names a path outside its folder is refused", /outside its folder/.test(refused?.message ?? "") && !existsSync(join(WORK, "dehors.txt")));
    let none = null;
    try {
      builder.archiveCommit(WORK);
    } catch (e) {
      none = e;
    }
    check("a folder without a repository is refused: a deployment sends ONE commit", none?.reason === "no-repository" && /Nothing was deployed/.test(none.message));

    // The task's code travels in its arguments, and the command that unpacks it really runs it.
    const d = builder.delivery();
    check("the task's code: one command, arguments of base64 without `$(`, a fingerprint", d.command[0] === "node" && d.args.length >= 1 && d.args.every((a) => a.length <= 100000 && /^[A-Za-z0-9+/=]+$/.test(a)) && /^[0-9a-f]{16}$/.test(d.fingerprint) && !d.command.join(" ").includes("$("));
    const env = { ...process.env, HV_BUILD_DIR: join(WORK, "delivered") };
    for (const k of Object.keys(env)) if (k.startsWith("HV_BUILD_") && k !== "HV_BUILD_DIR") delete env[k];
    const ran = spawnSync(process.execPath, [...d.command.slice(1), ...d.args], { encoding: "utf8", env, cwd: WORK, windowsHide: true });
    check("... delivered for real: the task starts, and stops at its first step for lack of a definition (code 10)", ran.status === 10 && /step sources: FAILED/.test(ran.stdout) && /STOPPED with code 10/.test(ran.stdout), `${ran.status} ${ran.stdout.slice(-300)} ${ran.stderr.slice(-300)}`);
  }

  // ── 2. A first deployment, from the person's machine ───────────────────────
  const dir = repository("atelier");
  let first;
  {
    const made = await cli(["create", "--name", "atelier", "--region", "fr-par"], { dir });
    check("the site is created (its project, its registry, its namespace)", made.code === 0 && made.out.created === true, JSON.stringify(made.out));
    await cli(["vars", "set", "--environments", "production,preview"], { dir, stdin: `DATABASE_URL=${SECRET_VALUE}\nNEXT_PUBLIC_SITE=bonjour\n` });
    const st = await cli(["status"], { dir });
    check("status says the host builds the site itself, with what a person is told", st.out.selfBuild?.by === "task" && st.out.build === "image" && /minutes|minimal/.test(JSON.stringify(st.out.selfBuild.estimate)));
    check("... and an organisation's harness is not told so", (await cli(["status"], { dir, ownMachine: false })).out.selfBuild === undefined);
    const refusedThere = await cli(["deploy"], { dir, ownMachine: false });
    check("an organisation's harness does not deploy from a machine (rule 1), as before", refusedThere.code !== 0 && /--ref <branch> \| --folder|continuous integration/.test(JSON.stringify(refusedThere.out)), JSON.stringify(refusedThere.out));

    // The project's manifest is committed, as a project's is; then one file is left uncommitted.
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "--no-verify", "-m", "manifest");
    writeFileSync(join(dir, ".env"), `DATABASE_URL=${SECRET_VALUE}\n`);
    writeFileSync(join(dir, "src", "app", "page.js"), "export default function Page() { return 'pas commité'; }\n");
    const head = git(dir, "rev-parse", "HEAD");
    const d = await cli(["deploy"], { dir });
    first = d.out;
    check("deploy starts ONE build for THIS commit and returns at once", d.code === 0 && first.sha === head && first.environment === "production" && /^[0-9a-f-]{36}$/.test(first.id ?? "") && first.first === true, JSON.stringify(d.out));
    check("... it says what is not committed is not online, the duration to expect, the cost, and how to wait", /not committed/.test(first.warning ?? "") && first.estimate?.minutes?.length === 2 && /EUR/.test(first.cost?.perBuild ?? "") && first.wait === `wait --id ${first.id} --timeout 900`);
    const archive = build.artifact(RG, `${[...scaleway.registries.values()][0].name}/sources`, `production-${head}`);
    const names = image.readTar(gunzipSync(archive)).map((e) => e.name);
    check("the commit's archive is in the site's registry: the commit's files, not the working tree, not the .env", names.includes("package.json") && names.includes("src/app/page.js") && !names.includes(".env") && image.readTar(gunzipSync(archive)).find((e) => e.name === "src/app/page.js").data.toString("utf8").includes("return null"));

    const def = [...build.definitions.values()][0];
    const site = [...scaleway.namespaces.values()][0];
    check("one build task for the site, in the site's own project, at the size the trial measured", build.definitions.size === 1 && def.name === "hv-build" && def.project_id === site.project_id && def.cpu_limit === 2240 && def.memory_limit === 4096 && def.job_timeout === "1800s" && def.environment_variables.HV_BUILD_SITE === site.id);
    check("... its code in its arguments, the official Node image, no retry", def.startup_command[0] === "node" && def.args.length >= 1 && /^docker\.io\/library\/node:/.test(def.image_uri) && def.retry_policy.max_retries === 0);
    const run = build.runs.get(first.id);
    check("... the run carries its own commit and environment, the definition none", run.environment_variables.HV_BUILD_SHA === head && run.environment_variables.HV_BUILD_ENVIRONMENT === "production" && def.environment_variables.HV_BUILD_SHA === undefined);
    const bearer = [...account.applications.values()].find((a) => a.name === "hypervibe-atelier-build");
    const rights = account.rightsOf(bearer?.id);
    check("the task's key: an application of its own, bounded to the site's project (rule 9)", Boolean(bearer) && JSON.stringify([...rights.sets].sort()) === JSON.stringify([...builder.BUILD_PERMISSIONS].sort()) && JSON.stringify(rights.projects) === JSON.stringify([site.project_id]));
    const ref = [...build.refs.values()][0];
    const keySecret = [...scaleway.secrets.values()].find((s) => s.name === "build-key");
    check("... handed by a reference to Secret Manager, under its variable, never in the definition", build.refs.size === 1 && ref.env_var.name === "HV_BUILD_KEY" && ref.secret_manager_id === keySecret?.id && keySecret.path === "/hypervibe/atelier" && leaks(JSON.stringify(def)).length === 0 && leaks(JSON.stringify(run)).length === 0);
    check("... its expiry recorded (the organisation caps its keys), and said", first.key.made === true && Boolean(first.key.expiresAt) && def.environment_variables.HV_BUILD_KEY_EXPIRES === first.key.expiresAt);
    check("nothing the command printed carries a secret", leaks(JSON.stringify(d.out)).length === 0);
  }

  // ── 3. Followed to the container, step by step ─────────────────────────────
  {
    progress.length = 0;
    const w = await cli(["wait", "--id", first.id, "--timeout", "60"], { dir });
    check("wait follows THIS deployment to a site that serves this commit (rule 7)", w.code === 0 && w.out.state === "ready" && w.out.sha === first.sha && /^https:\/\//.test(w.out.url ?? ""), JSON.stringify(w.out));
    check("... the task's steps are said as they end, then the container", ["sources", "values", "tools", "install", "build", "standalone", "layer", "base-image", "push"].every((s) => progress.some((l) => l === `build: ${s} done (${l.match(/\(([\d.]+) s\)/)?.[1]} s)`)) && progress.some((l) => /image pushed/.test(l)) && progress.some((l) => /^online: https:/.test(l)), progress.join(" | "));
    check("... and returned, each with its duration", w.out.steps.length === 9 && w.out.steps.every((s) => s.ok && typeof s.seconds === "number"));
    const web = [...scaleway.containers.values()].find((c) => c.name === "web");
    check("the container gets the image and the whole environment in ONE update: public values as variables, the others as secrets", web?.image === first.image && web.environment_variables.NEXT_PUBLIC_SITE === "bonjour" && web.environment_variables.DATABASE_URL === undefined && web.port === 8080 && web.min_scale === 0 && web.privacy === "public", JSON.stringify({ image: web?.image, env: web?.environment_variables }));
    check("the container is created at the harness's size, never at the provider's default, and marked as sized", web?.mvcpu_limit === builder.SITE_SIZE.mvcpu_limit && web.memory_limit_bytes === builder.SITE_SIZE.memory_limit_bytes && web.mvcpu_limit === 280 && web.memory_limit_bytes === 512 * 1024 * 1024 && web.tags.includes(builder.SIZED_TAG), JSON.stringify({ cpu: web?.mvcpu_limit, memory: web?.memory_limit_bytes, tags: web?.tags }));
    check("... the answer says the size, and no resizing (nothing was resized)", w.out.siteSize?.mvcpu === 280 && w.out.siteSize.memoryMB === 512 && w.out.siteResized === undefined, JSON.stringify(w.out.siteSize));
    const built = build.seen.commands.find((c) => c.args.includes("build"));
    check("the build read the environment's values, in standalone mode, and never saw the task's key", built.env.DATABASE_URL === SECRET_VALUE && built.env.NEXT_PUBLIC_SITE === "bonjour" && built.env.HYPERVIBE_STANDALONE === "1" && built.env.HV_BUILD_KEY === undefined && built.env.HYPERVIBE_PREVIEW === undefined);
    check("... installed from the frozen lockfile", build.seen.commands.some((c) => c.args.includes("install") && c.args.includes("--frozen-lockfile")));
    const space = [...scaleway.registries.values()][0].name;
    const repo = build.repos.get(`${RG}/${space}/site`);
    const manifest = JSON.parse(repo.manifests.get(`production-${first.sha}`).bytes.toString("utf8"));
    const config = JSON.parse(repo.blobs.get(manifest.config.digest).toString("utf8"));
    check("the image: the base's layers plus ONE, non-root user, port 8080, `node server.js`", manifest.layers.length === 3 && config.config.User === "node" && JSON.stringify(config.config.Cmd) === '["node","server.js"]' && config.config.WorkingDir === "/app" && "8080/tcp" in config.config.ExposedPorts && config.rootfs.diff_ids.length === 3 && config.config.Env.includes("PORT=8080"));
    const layerNames = image.readTar(gunzipSync(repo.blobs.get(manifest.layers[2].digest))).map((e) => e.name);
    check("... its layer holds the standalone server and the static files, and no value of the environment", layerNames.includes("app/server.js") && layerNames.includes("app/.next/static/chunks/main.js") && leaks(gunzipSync(repo.blobs.get(manifest.layers[2].digest)).toString("latin1")).length === 0);
    const bearer = [...account.applications.values()].find((a) => a.name === "hypervibe-atelier-build");
    check("the image is pushed by the task's own key, the archive by the account's", build.seen.pushes.some((p) => p.repository === `${space}/site` && p.by === bearer.id) && build.seen.pushes.some((p) => p.repository === `${space}/sources` && p.by === "account") && build.seen.keyAtRegistry === 0);
    check("after a first production deployment the site's address is written for the next build (read at the host, rule 5)", w.out.appUrl?.url === w.out.url && (await cli(["vars", "list"], { dir })).out.vars?.some?.((v) => v.name === "NEXT_PUBLIC_APP_URL") !== false);
    const never = await cli(["wait", "--sha", "f".repeat(40), "--timeout", "30"], { dir });
    check("a commit nothing ever started is said at once, with what starts it: a push deploys nothing here", never.code !== 0 && never.out.state === "failed" && never.out.notStarted === true && /never a push/.test(never.out.reason) && /host\.mjs deploy/.test(never.out.next));
    scw.configure({ credential: () => KEY, options: { ...OPTS, ownMachine: true }, projectDir: dir, fetchImpl: build.fetch });
    const mine = scw.rules();
    scw.configure({ credential: () => KEY, options: { ...OPTS, ownMachine: false }, projectDir: dir, fetchImpl: build.fetch });
    check("the project's rules say it too: deployed by a command, never by a push (and nothing of it in an organisation's project)", mine.length === 2 && /never by a push/.test(mine[0]) && /host\.mjs deploy/.test(mine[0]) && /commit first/.test(mine[0]) && scw.rules().length === 0);
    // The waiter every skill calls (wait-deploy.mjs): the project has a remote that does not hold
    // this commit. Elsewhere that means "nothing will build it"; here the harness built it.
    git(dir, "remote", "add", "origin", "https://forge.invalid/recette/atelier.git");
    const waiter = { module: scw, options: OPTS, credential: () => KEY, fetchImpl: build.fetch, ownMachine: true, onProgress: () => {} };
    const viaWaiter = await waitDeploy({ projectDir: dir, sha: first.sha, timeoutSeconds: 30, inject: waiter });
    check("the skills' waiter follows it too, for a commit no remote holds (nothing is pushed to deploy here)", viaWaiter.out.status === "ready" && viaWaiter.out.deployment?.commitSha === first.sha, JSON.stringify(viaWaiter.out));
    const noneViaWaiter = await waitDeploy({ projectDir: dir, sha: "e".repeat(40), timeoutSeconds: 30, inject: waiter });
    check("... and it passes on, at once, that nothing started a commit, with the gesture", noneViaWaiter.out.status === "failed" && /never a push/.test(noneViaWaiter.out.reason ?? "") && /host\.mjs deploy/.test(noneViaWaiter.out.next ?? ""), JSON.stringify(noneViaWaiter.out));
    // A project the repository's continuous integration still deploys (made before the build task,
    // or joined by collaborators): its answers stay what they were.
    {
      const org = [...account.applications.values()][0].organization_id;
      account.applications.set("porteur-ci", { id: "porteur-ci", name: "hypervibe-atelier-ci", description: "", organization_id: org });
      const viaCi = await cli(["wait", "--sha", "f".repeat(40), "--timeout", "0.05"], { dir });
      account.applications.delete("porteur-ci");
      check("a site whose repository's CI holds a key of its own may be deployed by a push: a commit nothing started here is waited for, as before", viaCi.out.state === "timeout" && viaCi.out.notStarted === undefined && /continuous integration may still be building/.test(viaCi.out.reason ?? ""), JSON.stringify(viaCi.out));
      writeFileSync(join(dir, "Dockerfile"), "FROM scratch\n");
      scw.configure({ credential: () => KEY, options: { ...OPTS, ownMachine: true }, projectDir: dir, fetchImpl: build.fetch });
      const withRecipe = scw.rules();
      rmSync(join(dir, "Dockerfile"));
      scw.configure({ credential: () => KEY, options: { ...OPTS, ownMachine: false }, projectDir: dir, fetchImpl: build.fetch });
      check("... and a project that carries the image's recipe keeps its rules as they were (its pushes deploy)", withRecipe.length === 0);
      const { memoryForge } = await import(pathToFileURL(join(HERE, "fixtures", "forge-memory.mjs")).href);
      const mem = memoryForge({ me: "alice" });
      const old = repository("ancien");
      git(old, "remote", "add", "origin", "https://forge.invalid/recette/ancien.git");
      mkdirSync(join(old, ".forge", "automations"), { recursive: true });
      writeFileSync(join(old, ".forge", "automations", "deploy"), "node host-ci.mjs deploy --environment production\n");
      const unpushedThere = await waitDeploy({ projectDir: old, sha: git(old, "rev-parse", "HEAD"), timeoutSeconds: 5, inject: { ...waiter, forgeModule: mem.module } });
      check("... and the skills' waiter still says a commit on no remote branch will not be built, when the repository's automation deploys", unpushedThere.out.status === "not-found" && /no remote branch/.test(unpushedThere.out.reason ?? ""), JSON.stringify(unpushedThere.out));
    }
    const again = await cli(["wait", "--sha", first.sha, "--timeout", "30"], { dir });
    check("the same deployment waited for again, by its commit: ready, nothing redone", again.code === 0 && again.out.state === "ready" && build.runs.size === 1);
  }

  // ── 4. A second deployment, a preview, the pruning ─────────────────────────
  {
    const keysBefore = account.keys.size;
    const sha2 = commit(dir, "src/app/page.js", "export default function Page() { return 'deux'; }\n");
    const d = await cli(["deploy"], { dir });
    const w = await cli(["wait", "--id", d.out.id, "--timeout", "60"], { dir });
    check("a second deployment: the same task, the same key (never read again nor made twice), no first-time notice", w.out.state === "ready" && w.out.sha === sha2 && d.out.first === false && d.out.key.made === false && account.keys.size === keysBefore && build.definitions.size === 1 && d.out.warning === undefined, JSON.stringify({ state: w.out.state, sha: w.out.sha === sha2, first: d.out.first, key: d.out.key.made, keys: [account.keys.size, keysBefore], definitions: build.definitions.size, warning: d.out.warning, reason: w.out.reason }));
    check("... the base image's layers are not copied twice", build.runs.get(d.out.id).said.some((l) => /base image read/.test(l)) && !build.runs.get(d.out.id).said.some((l) => /base layer copied/.test(l)));

    git(dir, "checkout", "-q", "-b", "feat/essai");
    const shaP = commit(dir, "src/app/page.js", "export default function Page() { return 'essai'; }\n");
    const p = await cli(["deploy", "--environment", "preview"], { dir });
    const pw = await cli(["wait", "--id", p.out.id, "--timeout", "60"], { dir });
    const pv = [...scaleway.containers.values()].find((c) => c.name === scw.previewName("feat/essai"));
    check("a preview goes the same way: a container of its branch, built with HYPERVIBE_PREVIEW", pw.out.state === "ready" && pw.out.sha === shaP && p.out.branch === "feat/essai" && pv?.image.endsWith(`:preview-${shaP}`) && pv.tags.includes("hypervibe-branch:feat/essai") && build.seen.commands.filter((c) => c.args.includes("build")).at(-1).env.HYPERVIBE_PREVIEW === "1");
    check("... production still serves its own commit", [...scaleway.containers.values()].find((c) => c.name === "web").image.endsWith(`:production-${sha2}`));
    git(dir, "checkout", "-q", "main");

    let last = sha2;
    for (let i = 0; i < 6; i += 1) {
      last = commit(dir, "src/app/page.js", `export default function Page() { return ${i}; }\n`);
      const x = await cli(["deploy"], { dir });
      await cli(["wait", "--id", x.out.id, "--timeout", "60"], { dir });
    }
    const tagsOf = (name) => {
      const im = [...scaleway.images.values()].find((i) => i.name === name);
      return [...scaleway.tags.values()].filter((t) => t.image_id === im?.id).map((t) => t.name);
    };
    check("the registry keeps the last five images, archives and reports of an environment", ["site", "sources", "build-report"].every((n) => tagsOf(n).filter((t) => t.startsWith("production-")).length === 5), JSON.stringify(["site", "sources", "build-report"].map((n) => tagsOf(n).length)));
    check("... never the one a container runs, nor another environment's", tagsOf("site").includes(`production-${last}`) && tagsOf("site").includes(`preview-${shaP}`));

    // The same commit deployed again after a variable changed (22/11/2026: a password chosen after
    // the last deployment never reached the site, the container already running that image).
    const web = () => [...scaleway.containers.values()].find((c) => c.name === "web");
    const avant = web().deployments;
    await cli(["vars", "set", "--environments", "production"], { dir, stdin: "ADMIN_PASSWORD_HASH_PROD=scrypt:nouveau\n" });
    const meme = await cli(["deploy"], { dir });
    const memeW = await cli(["wait", "--id", meme.out.id, "--timeout", "60"], { dir });
    check("the same commit deployed again: the container is updated all the same, and receives the variable changed since", memeW.out.state === "ready" && memeW.out.sha === last && web().deployments === avant + 1 && web().secret_environment_variables?.ADMIN_PASSWORD_HASH_PROD === "scrypt:nouveau", JSON.stringify({ state: memeW.out.state, deployments: [avant, web().deployments], reason: memeW.out.reason }));
    const encore = await cli(["wait", "--id", meme.out.id, "--timeout", "60"], { dir });
    check("... the same deployment waited for again: ready, and the container is not redeployed a second time", encore.out.state === "ready" && web().deployments === avant + 1, JSON.stringify({ state: encore.out.state, deployments: web().deployments }));
  }

  // ── 4b. A site made before the harness chose a size: brought to it once ────
  {
    const web = () => [...scaleway.containers.values()].find((c) => c.name === "web");
    const deployOnce = async (text) => {
      const sha = commit(dir, "src/app/page.js", text);
      const d = await cli(["deploy"], { dir });
      const w = await cli(["wait", "--id", d.out.id, "--timeout", "60"], { dir });
      return { sha, w };
    };
    // As the harness made it until 13/12/2026: no size asked, so the provider's default, no mark.
    Object.assign(web(), { mvcpu_limit: 1000, memory_limit_bytes: 2048 * 1000 * 1000, tags: web().tags.filter((t) => t !== builder.SIZED_TAG) });
    const before = web().deployments;
    const old = await deployOnce("export default function Page() { return 'ancien'; }\n");
    check("a container at the provider's default, which nobody chose, takes the harness's size at its next deployment", old.w.out.state === "ready" && web().mvcpu_limit === 280 && web().memory_limit_bytes === 512 * 1024 * 1024 && web().tags.includes(builder.SIZED_TAG) && web().tags.includes("hypervibe-site"), JSON.stringify({ cpu: web().mvcpu_limit, memory: web().memory_limit_bytes, tags: web().tags }));
    check("... in the same update as the image (one redeployment, not two)", web().deployments === before + 1 && web().image.endsWith(`:production-${old.sha}`));
    check("... and the answer says it, sizes before and after, with what to tell the person", old.w.out.siteResized?.from?.mvcpu === 1000 && old.w.out.siteResized.from.memoryMB === 2048 && old.w.out.siteResized.to.mvcpu === 280 && old.w.out.siteResized.to.memoryMB === 512 && /nobody chose/.test(old.w.out.siteResized.note) && /kept/.test(old.w.out.siteResized.note), JSON.stringify(old.w.out.siteResized));
    check("... and what it changes for a visitor: a smaller container wakes more slowly, and one instance always on removes the wait", /longer to wake/.test(old.w.out.siteResized.note) && /about 25 s/.test(old.w.out.siteResized.note) && /always-on --on/.test(old.w.out.siteResized.note), old.w.out.siteResized.note);
    // The size given back by hand afterwards (the mark is there): a choice, kept.
    Object.assign(web(), { mvcpu_limit: 1000, memory_limit_bytes: 2048 * 1024 * 1024 });
    const chosen = await deployOnce("export default function Page() { return 'choisi'; }\n");
    check("a size given by hand after that is a choice: kept by every later deployment, and nothing said", chosen.w.out.state === "ready" && web().mvcpu_limit === 1000 && web().memory_limit_bytes === 2048 * 1024 * 1024 && chosen.w.out.siteResized === undefined && chosen.w.out.siteSize?.mvcpu === 1000, JSON.stringify(chosen.w.out.siteSize));
    // An unmarked container at a size that is not the provider's default: somebody chose it.
    Object.assign(web(), { mvcpu_limit: 500, memory_limit_bytes: 1024 * 1024 * 1024, tags: web().tags.filter((t) => t !== builder.SIZED_TAG) });
    const sized = await deployOnce("export default function Page() { return 'regle'; }\n");
    check("an unmarked container at another size was sized by somebody: kept, and marked so that it is never looked at again", sized.w.out.state === "ready" && web().mvcpu_limit === 500 && web().memory_limit_bytes === 1024 * 1024 * 1024 && web().tags.includes(builder.SIZED_TAG) && sized.w.out.siteResized === undefined);
    const scw2 = await scw.limits();
    const option = scw.meta.costs.options.find((o) => o.verb === "alwaysOn");
    check("what the module announces is the size it creates: 0.28 vCPU and 512 MB, in the always-on cost and its option", /0\.28 vCPU, 512 MB/.test(scw2.sleep.alwaysOnCost) && /0\.28 vCPU, 512 MB/.test(option.name) && option.amount === 7 && /0\.28 vCPU and 512 MB/.test(scw2.cacheSurvives) && builder.SITE_SIZE.mvcpu_limit === 280, JSON.stringify({ cost: scw2.sleep.alwaysOnCost, option: option.name }));
    check("... and its costs say the size reserved is what is billed, and that robots keep a site awake", scw.meta.costs.billedWhen.some((l) => /size reserved/.test(l) && /robots/.test(l)));
    check("the wake it announces is the one of the size it creates (about 25 s), not the one measured at the provider's default", scw2.sleep.wakeSeconds === 25, String(scw2.sleep.wakeSeconds));
    // What keeping the site awake costs follows the size its container really has: Scaleway bills
    // the size reserved, and a figure for another size is a wrong figure.
    Object.assign(web(), { mvcpu_limit: 1000, memory_limit_bytes: 2048 * 1000 * 1000 });
    const atDefault = await cli(["always-on"], { dir });
    check("always-on says the cost at the size the container really has: about 34 EUR at the provider's default", atDefault.code === 0 && /about 34 EUR/.test(atDefault.out.cost) && /1 vCPU, 2048 MB/.test(atDefault.out.cost) && atDefault.out.size?.mvcpu === 1000 && atDefault.out.size.memoryMB === 2048, JSON.stringify(atDefault.out));
    Object.assign(web(), { mvcpu_limit: 250, memory_limit_bytes: 512 * 1024 * 1024 });
    const byHand = await cli(["always-on"], { dir });
    check("... about 6 EUR at a size chosen by hand (0.25 vCPU, 512 MB)", byHand.code === 0 && /about 6 EUR/.test(byHand.out.cost) && /0\.25 vCPU, 512 MB/.test(byHand.out.cost), JSON.stringify(byHand.out));
    Object.assign(web(), { ...builder.SITE_SIZE });
    const atCreated = await cli(["always-on"], { dir });
    check("... and about 7 EUR at the size a site is created at, the figure the module announces", atCreated.code === 0 && atCreated.out.cost === scw2.sleep.alwaysOnCost && /about 7 EUR/.test(atCreated.out.cost), JSON.stringify(atCreated.out));
    Object.assign(web(), { ...builder.SITE_SIZE });
  }

  // ── 4c. A later deployment is never replaced by the wait of an older one ───
  {
    const web = () => [...scaleway.containers.values()].find((c) => c.name === "web");
    const serves = (sha, environment = "production") => web().image.endsWith(`:${environment}-${sha}`);
    const page = (text) => commit(dir, "src/app/page.js", `export default function Page() { return '${text}'; }\n`);
    const wait = (id, more = []) => cli(["wait", "--id", id, "--timeout", "60", ...more], { dir });
    const shaA = page("ancienne");
    const a = await cli(["deploy"], { dir });
    const wa = await wait(a.out.id);
    const shaB = page("récente");
    const b = await cli(["deploy"], { dir });
    // The later one exists and is not online yet: the older one is, and says so.
    const still = web().deployments;
    const online = await wait(a.out.id);
    check("a deployment the site serves is ready when waited for again, a later one being on its way: nothing touched", wa.out.state === "ready" && online.code === 0 && online.out.state === "ready" && serves(shaA) && web().deployments === still, JSON.stringify(online.out).slice(0, 300));
    const wb = await wait(b.out.id);
    const settled = web().deployments;
    const back = await wait(a.out.id);
    check("the wait of an OLD deployment, run again once a later one is online: canceled, not a success, and the site keeps the later version", wb.out.state === "ready" && back.code !== 0 && back.out.state === "canceled" && serves(shaB) && web().deployments === settled, JSON.stringify({ code: back.code, state: back.out.state, image: web().image }));
    check("... it names the later deployment, its commit, and how to put the older version back on purpose", back.out.replacedBy?.id === b.out.id && back.out.replacedBy?.sha === shaB && back.out.reason?.includes(b.out.id) && /deploy --ref/.test(back.out.next ?? "") && back.out.next.includes(shaA), JSON.stringify(back.out).slice(0, 500));
    const bySha = await cli(["wait", "--sha", shaA, "--timeout", "60"], { dir });
    check("... the same by its commit", bySha.code !== 0 && bySha.out.state === "canceled" && serves(shaB), JSON.stringify(bySha.out).slice(0, 200));
    const inject = { module: scw, options: OPTS, credential: () => KEY, fetchImpl: build.fetch, ownMachine: true, onProgress: () => {} };
    const waiter = await waitDeploy({ projectDir: dir, id: a.out.id, timeoutSeconds: 30, inject });
    check("... the skills' waiter answers canceled (exit 1), with the reason and the gesture", waiter.code === 1 && waiter.out.status === "canceled" && waiter.out.reason?.includes(b.out.id) && /deploy --ref/.test(waiter.out.next ?? "") && serves(shaB), JSON.stringify(waiter.out).slice(0, 300));
    const pub = await publish(["--project-dir", dir, "--id", a.out.id], inject);
    check("... and the script that publishes says it was not published, for the same reason", pub.code === 1 && pub.out.published === false && pub.out.status === "canceled" && pub.out.reason?.includes(b.out.id) && serves(shaB), JSON.stringify(pub.out).slice(0, 300));
    const same = await wait(b.out.id);
    check("the later one waited for twice: ready, redeployed by nobody", same.out.state === "ready" && serves(shaB) && web().deployments === settled);

    // A WANTED return: the older commit deployed again is a new deployment, the latest one.
    const wanted = await cli(["deploy", "--ref", shaA], { dir });
    const wantedW = await wait(wanted.out.id);
    check("going back on purpose (the older commit deployed again) works: it is the latest deployment", wantedW.code === 0 && wantedW.out.state === "ready" && serves(shaA), JSON.stringify(wantedW.out).slice(0, 300));
    const late = await wait(b.out.id);
    check("... and the one it replaced does not come back by a wait", late.out.state === "canceled" && serves(shaA), JSON.stringify(late.out).slice(0, 200));

    // Two deployments seconds apart, the OLDER ending its build last.
    const shaC = page("lente");
    const c = await cli(["deploy"], { dir });
    // Its build is held back until the quick one is online.
    let release;
    const held = new Promise((r) => (release = r));
    beforeJobCall = async (url) => {
      if (url.includes(`/job-runs/${c.out.id}`)) await held;
    };
    const slow = wait(c.out.id);
    const shaD = page("rapide");
    const d = await cli(["deploy"], { dir });
    const quick = await wait(d.out.id);
    release();
    const slowW = await slow;
    beforeJobCall = null;
    check("two deployments seconds apart, the older ending its build last: the later one stays online, the older one says canceled", quick.out.state === "ready" && slowW.out.state === "canceled" && slowW.out.replacedBy?.id === d.out.id && serves(shaD), JSON.stringify({ quick: quick.out.state, slow: slowW.out.state, reason: slowW.out.reason, C: shaC.slice(0, 7), D: shaD.slice(0, 7), image: web().image }));

    // A later deployment that FAILED never reached the site: it stands in nobody's way.
    const shaE = page("bonne");
    const e1 = await cli(["deploy"], { dir });
    page("cassée");
    const e2 = await cli(["deploy"], { dir });
    build.commands = (command, args) => (args.includes("build") ? { code: 1, tail: "oups" } : null);
    const broken = await wait(e2.out.id);
    build.commands = null;
    const good = await wait(e1.out.id);
    check("a later deployment whose build failed replaces nothing: the older one goes online", broken.out.state === "failed" && good.out.state === "ready" && serves(shaE), JSON.stringify(good.out).slice(0, 300));

    // The rank of a deployment is the day it was asked for, not the day of a start made again.
    build.neverStarts = 1;
    page("départ manqué");
    const f1 = await cli(["deploy"], { dir });
    const shaG = page("suivante");
    await build.fetch(`https://api.scaleway.com/serverless-jobs/v1alpha2/regions/fr-par/job-runs/${f1.out.id}`, { headers: { "X-Auth-Token": KEY.secretKey } });
    build.neverStarts = 0;
    const g = await cli(["deploy"], { dir });
    const f1W = await wait(f1.out.id);
    const gW = await wait(g.out.id);
    check("a deployment whose start was made again after a later one was asked for is still the older one", f1W.out.state === "canceled" && gW.out.state === "ready" && serves(shaG), JSON.stringify({ f: f1W.out.state, g: gW.out.state, attempts: f1W.out.attempts }));

    // Previews: one container per branch, and nothing of another branch or of production counts.
    const preview = (branch) => [...scaleway.containers.values()].find((x) => x.name === scw.previewName(branch));
    git(dir, "checkout", "-q", "-b", "feat/un");
    const shaP1 = page("aperçu un");
    const p1 = await cli(["deploy", "--environment", "preview"], { dir });
    git(dir, "checkout", "-q", "-b", "feat/deux");
    page("aperçu deux");
    const p2 = await cli(["deploy", "--environment", "preview"], { dir });
    await wait(p2.out.id);
    const p1W = await wait(p1.out.id);
    check("a later preview of ANOTHER branch replaces nothing", p1W.out.state === "ready" && preview("feat/un")?.image.endsWith(`:preview-${shaP1}`), JSON.stringify(p1W.out).slice(0, 300));
    git(dir, "checkout", "-q", "feat/un");
    const shaP3 = page("aperçu un, suite");
    const p3 = await cli(["deploy", "--environment", "preview"], { dir });
    await wait(p3.out.id);
    const p1Again = await wait(p1.out.id);
    check("... a later one of the SAME branch does: canceled, its container keeps the later version", p1Again.out.state === "canceled" && preview("feat/un").image.endsWith(`:preview-${shaP3}`) && /--environment preview/.test(p1Again.out.next ?? ""), JSON.stringify(p1Again.out).slice(0, 300));
    git(dir, "checkout", "-q", "main");
    const prod = await wait(g.out.id);
    check("... and production is not concerned by them", prod.out.state === "ready" && serves(shaG));
    const told = await publish(["--project-dir", dir, "--check"], inject);
    check("the passage the skills follow says what canceled means, and that nothing is to be repaired", /"canceled"/.test(told.out.do ?? "") && /later deployment/.test(told.out.do ?? ""), told.out.do);
  }

  // ── 5. A build that fails, said with the end of its output ─────────────────
  {
    const before = [...scaleway.containers.values()].find((c) => c.name === "web").image;
    commit(dir, "src/app/page.js", "export default function Page() { return oups; }\n");
    build.commands = (command, args) => (args.includes("build") ? { code: 1, tail: "./src/app/page.js\nType error: Cannot find name 'oups'.\n ELIFECYCLE  Command failed with exit code 1." } : null);
    progress.length = 0;
    const d = await cli(["deploy"], { dir });
    const w = await cli(["wait", "--id", d.out.id, "--timeout", "60"], { dir });
    build.commands = null;
    check("a build that fails ends the wait as a failure, at its step", w.code !== 0 && w.out.state === "failed" && w.out.step === "build" && w.out.code === 13, JSON.stringify(w.out).slice(0, 400));
    check("... with the end of what `next build` printed, and the gesture that follows", /Type error: Cannot find name 'oups'/.test(w.out.output ?? "") && /pnpm build/.test(w.out.reason) && /commit, then deploy again/.test(w.out.next) && progress.includes(`build: build FAILED (${progress.find((l) => /build FAILED/.test(l))?.match(/\(([\d.]+) s\)/)?.[1]} s)`));
    check("... and production keeps serving the previous commit", [...scaleway.containers.values()].find((c) => c.name === "web").image === before);
    const viaWaiter = await waitDeploy({ projectDir: dir, sha: d.out.sha, timeoutSeconds: 30, inject: { module: scw, options: OPTS, credential: () => KEY, fetchImpl: build.fetch, ownMachine: true, onProgress: () => {} } });
    check("... the skills' waiter passes the step, the output and the gesture on", viaWaiter.out.status === "failed" && viaWaiter.out.step === "build" && /Type error/.test(viaWaiter.out.output ?? "") && /deploy again/.test(viaWaiter.out.next ?? ""), JSON.stringify(viaWaiter.out).slice(0, 300));
  }

  // ── 6. A build that lacks memory: started again larger, and remembered ─────
  {
    const sha = commit(dir, "src/app/page.js", "export default function Page() { return 'gros'; }\n");
    build.oomUnder = 8192;
    progress.length = 0;
    const d = await cli(["deploy"], { dir });
    const w = await cli(["wait", "--id", d.out.id, "--timeout", "60"], { dir });
    check("a build killed for lack of memory is started again ONCE at the next size, and ends online", w.code === 0 && w.out.state === "ready" && w.out.sha === sha && w.out.resized?.from === 4096 && w.out.resized?.to === 8192, JSON.stringify(w.out).slice(0, 300));
    check("... said while it happens", progress.some((l) => /lacked memory at 4096 MB: started again with 8192 MB/.test(l)));
    const site = [...scaleway.namespaces.values()][0];
    check("... and the site remembers it: its later builds start there", site.tags.includes("hypervibe-build-size:1") && [...build.definitions.values()][0].memory_limit === 8192 && [...build.definitions.values()][0].cpu_limit === 4000);
    build.oomUnder = 99999;
    commit(dir, "src/app/page.js", "export default function Page() { return 'trop gros'; }\n");
    const d2 = await cli(["deploy"], { dir });
    const w2 = await cli(["wait", "--id", d2.out.id, "--timeout", "60"], { dir });
    build.oomUnder = 0;
    check("at the largest size it is said as it is, never tried for ever", w2.out.state === "failed" && /lacked memory at 8192 MB/.test(w2.out.memory ?? "") && d2.out.size.memory_limit === 8192 && [...build.runs.values()].filter((r) => r.environment_variables.HV_BUILD_SHA === d2.out.sha).length === 1);
  }

  // ── 7. A run the provider never starts (seen on a real account on 20/11/2026: interrupted,
  //       technical_error, no start date); a task written only when it changed; a wait that times out ──
  {
    const runsOf = (sha) => [...build.runs.values()].filter((r) => r.environment_variables.HV_BUILD_SHA === sha);
    const web = () => [...scaleway.containers.values()].find((c) => c.name === "web");
    // Once: the same deployment is started again by itself, and ends online.
    const sha = commit(dir, "src/app/page.js", "export default function Page() { return 'départ'; }\n");
    build.neverStarts = 1;
    const d = await cli(["deploy"], { dir });
    jobCalls.length = 0;
    progress.length = 0;
    const w = await cli(["wait", "--id", d.out.id, "--timeout", "60"], { dir });
    check("a run the provider never started is no build failure: the same deployment is started again by itself, and ends online", w.code === 0 && w.out.state === "ready" && w.out.sha === sha && runsOf(sha).length === 2 && runsOf(sha).filter((r) => !r.started_at).length === 1 && web().image.endsWith(`:production-${sha}`), JSON.stringify(w.out).slice(0, 400));
    check("... it is said as it happens, with the attempt's rank", progress.some((l) => /did not start the build task \(technical_error\): nothing ran, new attempt 2 of 3/.test(l)), progress.join(" | "));
    check("... the identifier deploy gave stays the deployment's, the run that replaced it is named, the attempts counted", w.out.id === d.out.id && Boolean(w.out.run) && w.out.run !== d.out.id && w.out.attempts === 2, JSON.stringify({ id: w.out.id, first: d.out.id, run: w.out.run, attempts: w.out.attempts }));
    check("... the task is started again as it is: neither its definition nor its reference to the key is written", jobCalls.filter((c) => STARTS_RUN.test(c)).length === 1 && !jobCalls.some((c) => WRITES_TASK.test(c)), jobCalls.join(" | "));
    const sameId = await cli(["wait", "--id", d.out.id, "--timeout", "60"], { dir });
    check("... waited for again with the FIRST identifier, it is the run that replaced it that is read: ready, nothing started twice", sameId.out.state === "ready" && sameId.out.id === d.out.id && sameId.out.attempts === 2 && runsOf(sha).length === 2, JSON.stringify(sameId.out).slice(0, 300));
    const bySkill = await waitDeploy({ projectDir: dir, id: d.out.id, timeoutSeconds: 30, inject: { module: scw, options: OPTS, credential: () => KEY, fetchImpl: build.fetch, ownMachine: true, onProgress: () => {} } });
    check("... and the skills' waiter passes the number of attempts on", bySkill.out.status === "ready" && bySkill.out.attempts === 2, JSON.stringify(bySkill.out).slice(0, 300));

    // Three times: the failure is said, with the number of attempts; never a fourth start.
    const sha3 = commit(dir, "src/app/page.js", "export default function Page() { return 'trois départs'; }\n");
    build.neverStarts = 3;
    const d3 = await cli(["deploy"], { dir });
    progress.length = 0;
    const w3 = await cli(["wait", "--id", d3.out.id, "--timeout", "60"], { dir });
    check("three starts the provider missed: the failure is said with the number of attempts, and nothing is tried a fourth time", w3.code !== 0 && w3.out.state === "failed" && /could not start the build task \(technical_error\), 3 attempts: nothing of it ran/.test(w3.out.reason ?? "") && w3.out.attempts === 3 && w3.out.id === d3.out.id && runsOf(sha3).length === 3 && /nothing is to undo/.test(w3.out.next ?? ""), JSON.stringify({ ...w3.out, runs: runsOf(sha3).length }).slice(0, 500));
    check("... each new attempt was said, and production still serves the commit before", [2, 3].every((n) => progress.some((l) => l.includes(`new attempt ${n} of 3`))) && web().image.endsWith(`:production-${sha}`), progress.join(" | "));
    const w3again = await cli(["wait", "--id", d3.out.id, "--timeout", "60"], { dir });
    check("... asked again, the same answer, and still no fourth run", w3again.out.state === "failed" && w3again.out.attempts === 3 && w3again.out.id === d3.out.id && runsOf(sha3).length === 3, JSON.stringify(w3again.out).slice(0, 300));
    build.neverStarts = 0;
    check("only a run that never started is started again: not one that ran and was interrupted, not one a person cancelled, not one still queued", builder.neverStarted({ state: "interrupted", reason: "technical_error" }) === true && builder.neverStarted({ state: "interrupted", started_at: "2026-11-20T10:00:00Z" }) === false && builder.neverStarted({ state: "canceled" }) === false && builder.neverStarted({ state: "queued" }) === false && builder.START_ATTEMPTS === 3);

    // The task is written only when it changed, and then read back before a run is started.
    const sha4 = commit(dir, "src/app/page.js", "export default function Page() { return 'rien de neuf dans la tâche'; }\n");
    jobCalls.length = 0;
    const d4 = await cli(["deploy"], { dir });
    check("a deployment that changes nothing of the task writes nothing of it (its variables are compared whatever the order the provider returns them in)", d4.code === 0 && !jobCalls.some((c) => WRITES_TASK.test(c)) && jobCalls.filter((c) => STARTS_RUN.test(c)).length === 1, jobCalls.join(" | "));
    const w4 = await cli(["wait", "--id", d4.out.id, "--timeout", "60"], { dir });
    check("... and goes online in one start, no attempt counted", w4.out.state === "ready" && w4.out.sha === sha4 && w4.out.attempts === undefined && w4.out.run === undefined);
    [...build.definitions.values()][0].environment_variables.HV_BUILD_CODE = "an-older-harness";
    commit(dir, "src/app/page.js", "export default function Page() { return 'tâche mise à jour'; }\n");
    jobCalls.length = 0;
    const d5 = await cli(["deploy"], { dir });
    const written = jobCalls.findIndex((c) => c === "PATCH job-definitions/<id>");
    const readBack = jobCalls.findIndex((c, i) => i > written && c === "GET job-definitions/<id>");
    const started = jobCalls.findIndex((c) => STARTS_RUN.test(c));
    check("a task that changed (a harness update) is written, then READ BACK before its run is started", d5.code === 0 && written >= 0 && readBack > written && started > readBack, jobCalls.join(" | "));
    const w5 = await cli(["wait", "--id", d5.out.id, "--timeout", "60"], { dir });
    check("... and its deployment ends online", w5.out.state === "ready");
    build.finishesAfter = 1000;
    const d2 = await cli(["deploy"], { dir });
    const t = await cli(["wait", "--id", d2.out.id, "--timeout", "0.05"], { dir });
    check("a wait that times out says where the build is, and keeps its identifier", t.code !== 0 && t.out.state === "timeout" && t.out.id === d2.out.id && /still (queued|running)/.test(t.out.reason));
    build.finishesAfter = 2;
    const later = await cli(["wait", "--id", d2.out.id, "--timeout", "60"], { dir });
    check("... and the same deployment, waited for again, ends online", later.out.state === "ready" && later.out.sha === d2.out.sha);
  }

  // ── 7b. Two waits on the same deployment never start two replacements ──────
  {
    const def = [...build.definitions.values()][0];
    const runsOf = (sha) => [...build.runs.values()].filter((r) => r.environment_variables.HV_BUILD_SHA === sha);
    /** What another wait would do: start the replacement of this deployment, at this rank. */
    const rival = async (first, sha, rank, id) => {
      const r = await build.fetch(`https://api.scaleway.com/serverless-jobs/v1alpha2/regions/fr-par/job-definitions/${def.id}/start`, { method: "POST", headers: { "X-Auth-Token": KEY.secretKey, "content-type": "application/json" }, body: JSON.stringify({ environment_variables: { HV_BUILD_ENVIRONMENT: "production", HV_BUILD_SHA: sha, HV_BUILD_BRANCH: "feat/essai", HV_BUILD_FIRST: first, HV_BUILD_RUN: String(rank) } }) });
      const made = (await r.json()).job_runs[0];
      if (!id) return made.id;
      const run = build.runs.get(made.id);
      build.runs.delete(made.id);
      run.id = id;
      build.runs.set(id, run);
      return id;
    };
    // The other wait started the replacement during this one's pause: it is found, none is made.
    const shaA = commit(dir, "src/app/page.js", "export default function Page() { return 'deux attentes'; }\n");
    build.neverStarts = 1;
    const a = await cli(["deploy"], { dir });
    progress.length = 0;
    let theirs = null;
    beforeJobCall = async (url, method) => {
      if (theirs || method !== "GET" || !/\/job-runs\?/.test(url) || !progress.some((l) => l.includes("new attempt 2 of 3"))) return;
      theirs = "pending";
      theirs = await rival(a.out.id, shaA, 2);
    };
    const wa = await cli(["wait", "--id", a.out.id, "--timeout", "60"], { dir });
    beforeJobCall = null;
    check("two waits on one deployment: the replacement another wait started during the pause is looked for before one is made, and followed", wa.out.state === "ready" && wa.out.run === theirs && wa.out.attempts === 2 && runsOf(shaA).length === 2, JSON.stringify({ state: wa.out.state, run: wa.out.run, theirs, attempts: wa.out.attempts, runs: runsOf(shaA).length }));
    // Both started one in the same instant: both follow the same, the first by identifier.
    const shaB = commit(dir, "src/app/page.js", "export default function Page() { return 'deux départs au même instant'; }\n");
    build.neverStarts = 1;
    const b = await cli(["deploy"], { dir });
    progress.length = 0;
    const FIRST_BY_ID = "00000000-0000-4000-8000-000000000001";
    let twin = null;
    beforeJobCall = async (url, method) => {
      if (twin || method !== "POST" || !/\/start$/.test(url) || !progress.some((l) => l.includes("new attempt 2 of 3"))) return;
      twin = "pending";
      twin = await rival(b.out.id, shaB, 2, FIRST_BY_ID);
    };
    const wb = await cli(["wait", "--id", b.out.id, "--timeout", "60"], { dir });
    beforeJobCall = null;
    check("... and two replacements of the same rank, made in the same instant: every wait follows the same one (the first by identifier), counted once", wb.out.state === "ready" && wb.out.run === FIRST_BY_ID && wb.out.attempts === 2 && runsOf(shaB).length === 3, JSON.stringify({ state: wb.out.state, run: wb.out.run, attempts: wb.out.attempts, runs: runsOf(shaB).length, reason: wb.out.reason }));
    const wbAgain = await cli(["wait", "--id", b.out.id, "--timeout", "60"], { dir });
    check("... asked again, the same run, nothing started", wbAgain.out.state === "ready" && wbAgain.out.run === FIRST_BY_ID && wbAgain.out.attempts === 2 && runsOf(shaB).length === 3);
  }

  // ── 7c. The ONE script the skills call to put online what just changed ─────
  {
    const mine = { module: scw, options: OPTS, credential: () => KEY, fetchImpl: logged, ownMachine: true, onProgress: (line) => progress.push(line) };
    const theirs = { ...mine, ownMachine: false };
    const runsBefore = build.runs.size;
    jobCalls.length = 0;
    const asked = await publish(["--check", "--project-dir", dir], mine);
    check("publish --check: this project goes online by its host, said with ONE passage a skill follows, the duration and the cost", asked.code === 0 && asked.out.how === "host" && /a push publishes nothing/.test(asked.out.do) && /publish\.mjs" --project-dir/.test(asked.out.do) && /about 3 to 8 minutes/.test(asked.out.do) && /the guardrail asks/.test(asked.out.do) && /run it in the background/.test(asked.out.do) && /--id/.test(asked.out.do) && asked.out.estimate?.minutes?.length === 2 && /EUR/.test(asked.out.cost?.perBuild ?? ""), JSON.stringify(asked.out).slice(0, 600));
    check("... read only: nothing is asked of the provider's Jobs API, nothing is started", jobCalls.length === 0 && build.runs.size === runsBefore, jobCalls.join(" | "));
    check("... an organisation's harness is told its pushes deploy, as before", (await publish(["--check", "--project-dir", dir], theirs)).out.how === "repository" && (await publishedBy({ projectDir: dir, inject: theirs })).how === "repository");
    const idle = await publish(["--project-dir", dir], theirs);
    check("... and there the script deploys nothing and says so: the skill's own push is the publication", idle.code === 0 && idle.out.published === false && idle.out.how === "repository" && /Nothing was done/.test(idle.out.do) && build.runs.size === runsBefore);
    const { memoryForge } = await import(pathToFileURL(join(HERE, "fixtures", "forge-memory.mjs")).href);
    const old = join(WORK, "ancien");
    check("... a person's project its repository's automation still deploys is told its pushes deploy", (await publish(["--check", "--project-dir", old], { ...mine, forgeModule: memoryForge({ me: "alice" }).module })).out.how === "repository");

    const sha = commit(dir, "src/app/page.js", "export default function Page() { return 'publié par le script'; }\n");
    progress.length = 0;
    const done = await publish(["--project-dir", dir], mine);
    check("publish: the commit at HEAD is deployed, followed, and answered once: online, this commit", done.code === 0 && done.out.how === "host" && done.out.published === true && done.out.status === "ready" && done.out.sha === sha && /^https:\/\//.test(done.out.url ?? "") && done.out.steps?.length === 9 && done.out.first === false && build.runs.size === runsBefore + 1 && progress.some((l) => /^build: build done/.test(l)), JSON.stringify(done.out).slice(0, 500));
    check("... the container serves it", [...scaleway.containers.values()].find((c) => c.name === "web").image.endsWith(`:production-${sha}`));
    commit(dir, "src/app/page.js", "export default function Page() { return 'cassé'; }\n");
    build.commands = (command, args) => (args.includes("build") ? { code: 1, tail: "Type error: Property 'prix' does not exist\n  at src/app/page.js:3" } : null);
    const broken = await publish(["--project-dir", dir], mine);
    build.commands = null;
    check("... a build that fails: exit 1, the step, the end of what it printed, the gesture that follows", broken.code === 1 && broken.out.published === false && broken.out.status === "failed" && broken.out.step === "build" && /Property 'prix' does not exist/.test(broken.out.output ?? "") && Boolean(broken.out.next) && [...scaleway.containers.values()].find((c) => c.name === "web").image.endsWith(`:production-${sha}`), JSON.stringify(broken.out).slice(0, 500));
    commit(dir, "src/app/page.js", "export default function Page() { return 'long'; }\n");
    build.finishesAfter = 1000;
    const slow = await publish(["--project-dir", dir, "--timeout", "0.05"], mine);
    const runsThen = build.runs.size;
    build.finishesAfter = 2;
    const resumed = await publish(["--id", slow.out.id, "--project-dir", dir], mine);
    check("... a timeout says how to keep following it, and --id follows THAT deployment: never a second one", slow.code === 2 && slow.out.status === "timeout" && new RegExp(`--id ${slow.out.id}`).test(slow.out.next ?? "") && resumed.code === 0 && resumed.out.status === "ready" && resumed.out.id === slow.out.id && build.runs.size === runsThen, JSON.stringify({ slow: slow.out, resumed: resumed.out }).slice(0, 500));
    const preview = await publish(["--project-dir", dir, "--environment", "preview"], mine);
    check("... and a preview goes the same way", preview.code === 0 && preview.out.environment === "preview" && preview.out.status === "ready" && /^https:\/\//.test(preview.out.url ?? ""), JSON.stringify(preview.out).slice(0, 300));
    check("a project without a sign-in is published as before: nothing given, nothing read", !("signIn" in done.out) && !("signInAddress" in done.out) && !(await cli(["vars", "list"], { dir })).out.vars.some((v) => v.name === "AUTH_URL"));

    // The same project once it has a sign-in (20/11/2026): this host tells the sign-in nothing,
    // so the site is given its address BEFORE the deployment, and the sign-in is read after it.
    const signInReads = [];
    const answering = (status, body) => ({ tries: 1, fetchImpl: async (url, init) => (signInReads.push({ url: String(url), redirect: init?.redirect }), new Response(body, { status })) });
    const shaSignIn = commit(dir, "package.json", JSON.stringify({ name: "atelier", packageManager: "pnpm@11.1.1", scripts: { build: "next build" }, dependencies: { "next-auth": "5.0.0-beta.32" } }, null, 2));
    const site = (await cli(["address"], { dir })).out.url;
    const first = await publish(["--project-dir", dir], { ...mine, signInCheck: answering(200, '{"credentials":{"id":"credentials"}}') });
    const held = (await cli(["vars", "list"], { dir })).out.vars.find((v) => v.name === "AUTH_URL");
    check("a project that has a sign-in: the site is given its address at the host before the deployment, the one read there, for production only", first.code === 0 && first.out.sha === shaSignIn && first.out.signInAddress?.status === "written" && first.out.signInAddress.url === new URL(site).origin && JSON.stringify(held?.environments) === '["production"]', JSON.stringify({ given: first.out.signInAddress, held, site }));
    check("... and the sign-in is read online afterwards, at that address: it answers", first.out.signIn?.ok === true && signInReads.length === 1 && signInReads[0].url === `${new URL(site).origin}/api/auth/providers` && signInReads[0].redirect === "manual", JSON.stringify({ signIn: first.out.signIn, signInReads }));
    commit(dir, "src/app/page.js", "export default function Page() { return 'avec la connexion'; }\n");
    const refusing = await publish(["--project-dir", dir], { ...mine, signInCheck: answering(500, '{"message":"There was a problem with the server configuration. Check the server logs for more information."}') });
    check("... a sign-in that refuses its configuration online is SAID by the publication (the site is online, nobody can sign in), with the gesture, and the address in place is left as it is", refusing.code === 0 && refusing.out.published === true && refusing.out.signIn?.ok === false && refusing.out.signIn.reason === "configuration" && refusing.out.signIn.atHost === true && Boolean(refusing.out.signIn.next) && !("signInAddress" in refusing.out), JSON.stringify(refusing.out.signIn));
    // A preview has one address per branch (21/11/2026): its deployment gives it its own, in its
    // container's variables, and its sign-in is read there. The branch's container exists already
    // (a preview published above): its address is known, and given in the same update.
    const pvName = scw.previewName("main");
    const updatesBefore = [...scaleway.containers.values()].find((c) => c.name === pvName)?.deployments ?? 0;
    const sidePreview = await publish(["--project-dir", dir, "--environment", "preview"], { ...mine, signInCheck: answering(200, "{}") });
    const pv = [...scaleway.containers.values()].find((c) => c.name === pvName);
    const pvOrigin = pv?.public_endpoint ? `https://${pv.public_endpoint}` : null;
    check("a preview of a project that has a sign-in: its deployment gives it ITS OWN address, in its container's plain variables, in the same update", sidePreview.code === 0 && sidePreview.out.status === "ready" && pv?.environment_variables?.AUTH_URL === pvOrigin && pv?.secret_environment_variables?.AUTH_URL === undefined && pv.deployments === updatesBefore + 1 && sidePreview.out.signInAddress?.url === pvOrigin && sidePreview.out.signInAddress.environment === "preview", JSON.stringify({ out: sidePreview.out.signInAddress, env: pv?.environment_variables, pvOrigin, updates: [updatesBefore, pv?.deployments] }));
    check("... and its sign-in is read online at the preview's address, not production's", sidePreview.out.signIn?.ok === true && sidePreview.out.signIn.environment === "preview" && signInReads.length === 3 && signInReads[2].url === `${pvOrigin}/api/auth/providers`, JSON.stringify({ signIn: sidePreview.out.signIn, reads: signInReads.map((x) => x.url) }));
    const heldAfter = (await cli(["vars", "list"], { dir })).out.vars.find((v) => v.name === "AUTH_URL");
    check("... nothing is written among the previews' shared values: AUTH_URL stays production's alone at the host", JSON.stringify(heldAfter?.environments) === '["production"]', JSON.stringify(heldAfter));
    // A branch's FIRST preview: its address exists once its container does, and is given in one more update.
    git(dir, "checkout", "-q", "-b", "feat/connexion");
    commit(dir, "src/app/page.js", "export default function Page() { return 'connexion en préversion'; }\n");
    progress.length = 0;
    const firstPv = await cli(["deploy", "--environment", "preview"], { dir });
    const firstPvWait = await cli(["wait", "--id", firstPv.out.id, "--timeout", "60"], { dir });
    const pv2 = [...scaleway.containers.values()].find((c) => c.name === scw.previewName("feat/connexion"));
    const pv2Origin = pv2?.public_endpoint ? `https://${pv2.public_endpoint}` : null;
    check("a branch's first preview: created, then given its own address in one more update, said, and waited for until it serves with it", firstPvWait.code === 0 && firstPvWait.out.state === "ready" && pv2?.environment_variables?.AUTH_URL === pv2Origin && pv2.deployments === 2 && firstPvWait.out.signInAddress?.url === pv2Origin && progress.some((l) => /receives its own address for the sign-in/.test(l)) && build.runs.get(firstPv.out.id)?.environment_variables?.HV_BUILD_SIGN_IN === "1", JSON.stringify({ out: firstPvWait.out, env: pv2?.environment_variables, deployments: pv2?.deployments }).slice(0, 500));
    const viaWaiterPv = await waitDeploy({ projectDir: dir, target: "preview", id: firstPv.out.id, timeoutSeconds: 30, inject: { module: scw, options: OPTS, credential: () => KEY, fetchImpl: build.fetch, ownMachine: true, onProgress: () => {} } });
    check("... waited for again: ready, its address given once (no third update)", viaWaiterPv.out.status === "ready" && pv2.deployments === 2, JSON.stringify(viaWaiterPv.out).slice(0, 300));
    git(dir, "checkout", "-q", "main");
    // A project without a sign-in: its previews receive no address, as before (section 4).
    check("a project without a sign-in gives its previews no address (the preview of section 4)", [...scaleway.containers.values()].find((c) => c.name === scw.previewName("feat/essai"))?.environment_variables?.AUTH_URL === undefined);
  }

  // ── 8. The task's key renewed before it expires, and on request ────────────
  {
    const def = [...build.definitions.values()][0];
    const bearer = [...account.applications.values()].find((a) => a.name === "hypervibe-atelier-build");
    const old = [...account.keys.values()].filter((k) => k.application_id === bearer.id).map((k) => k.access_key);
    def.environment_variables.HV_BUILD_KEY_EXPIRES = new Date(Date.now() + 10 * 86400000).toISOString();
    commit(dir, "src/app/page.js", "export default function Page() { return 'clé'; }\n");
    const d = await cli(["deploy"], { dir });
    const w = await cli(["wait", "--id", d.out.id, "--timeout", "60"], { dir });
    const now = [...account.keys.values()].filter((k) => k.application_id === bearer.id).map((k) => k.access_key);
    const ref = [...build.refs.values()][0];
    const versions = scaleway.versions.get(ref.secret_manager_id).filter((v) => v.status === "enabled");
    check("a key that expires within a month is renewed at the next deployment: a new key, the old one gone, the reference moved", d.out.key.made === true && d.out.key.renewed === true && now.length === 1 && !old.includes(now[0]) && versions.length === 1 && String(versions[0].revision) === String(ref.secret_manager_version) && w.out.state === "ready", JSON.stringify({ key: d.out.key, now, versions: versions.map((v) => v.revision), ref: ref.secret_manager_version }));
    commit(dir, "src/app/page.js", "export default function Page() { return 'clé 2'; }\n");
    const forced = await cli(["deploy", "--renew-build-key"], { dir });
    const fw = await cli(["wait", "--id", forced.out.id, "--timeout", "60"], { dir });
    check("... and on request (--renew-build-key)", forced.out.key.made === true && fw.out.state === "ready" && [...account.keys.values()].filter((k) => k.application_id === bearer.id).length === 1 && !now.includes([...account.keys.values()].find((k) => k.application_id === bearer.id).access_key));
  }

  // ── 9. No secret where a person or a console reads ─────────────────────────
  {
    const everything = JSON.stringify([...build.definitions.values()]) + JSON.stringify([...build.runs.values()].map(({ said, ...r }) => r)) + progress.join("\n") + JSON.stringify(build.seen.tokenRequests);
    check("no key and no value in a definition, a run's variables or arguments, nor in what is said", leaks(everything).length === 0);
    check("the registry never receives a key: a token is asked for it, with the key, at the token service only", build.seen.keyAtRegistry === 0 && build.seen.tokenRequests.length > 0 && build.seen.tokenRequests.every((t) => t.known));
    const reports = [...build.repos.entries()].filter(([name]) => name.endsWith("/build-report")).flatMap(([, r]) => [...r.blobs.values()].map((b) => b.toString("utf8")));
    check("the task's reports carry no secret either", reports.length > 0 && leaks(reports.join("\n")).length === 0);
  }

  // ── 10. Destroying the site removes its build ──────────────────────────────
  {
    const gone = await cli(["destroy", "--confirm", "atelier"], { dir });
    check("destroying the site says what stays at the provider, why, that it costs nothing, how to remove it, and names the Project (a later step that removes it says so)", gone.out.remains?.length === 1 && /Project "hypervibe-atelier"/.test(gone.out.remains[0].what) && /storage and database/.test(gone.out.remains[0].why) && /nothing/.test(gone.out.remains[0].cost) && /Delete Project/.test(gone.out.remains[0].remove) && gone.out.remains[0].scope === "hypervibe-atelier" && [...account.projects.values()].some((p) => p.name === "hypervibe-atelier"), JSON.stringify(gone.out));
    check("destroying the site removes its build task, its key's secret, its bearer, its policy and its keys", gone.code === 0 && build.definitions.size === 0 && build.refs.size === 0 && ![...account.applications.values()].some((a) => a.name === "hypervibe-atelier-build") && ![...account.policies.values()].some((p) => p.name === "hypervibe-atelier-build") && ![...scaleway.secrets.values()].some((s) => s.name === "build-key" && s.status !== "scheduled_for_deletion"), JSON.stringify(gone.out));
  }
} catch (e) {
  failures += 1;
  console.log(`FAIL the recette stopped: ${e?.stack ?? e}`);
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks`);
if (failures) {
  console.error(`${failures} FAILURE(S)`);
  process.exit(1);
}
