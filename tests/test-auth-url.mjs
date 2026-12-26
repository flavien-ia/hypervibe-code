#!/usr/bin/env node
// test-auth-url.mjs - The sign-in knows the site's address at every host, and something READS that
// it answers online (20/11/2026).
//
// The first real /bootstrap on a host that runs a container ended with the site online, its admin
// space closed as it should, and every route of the sign-in (/api/auth/csrf, /providers, /session)
// answering 500, "There was a problem with the server configuration". The sign-in library trusts a
// request's address only when it is told the site's (AUTH_URL), or on a platform it recognises by
// itself; and in a container the site's own server reads every request as asked at the address it
// listens on. Nothing in the harness gave the site its address, and nothing read the sign-in
// online: every way to sign in was dead on any host but the default one. This recette holds:
//   1. each host module says whether the platform tells the sign-in the site's address by itself
//      (meta.implicit.signInAddress, an entry of the contract's IMPLICIT);
//   2. where it does not, the site is given AUTH_URL at its host, for production only, with the
//      address READ at the host: never a header's, never this machine's, never in the local .env,
//      never over one already there (but for the address just chosen), and nothing at all on the
//      default stack;
//   3. the read of the sign-in online: 200 and its ways to sign in, or what it answered and the
//      gesture that follows;
//   4. the installations of the sign-in call it, and so does the one script that puts a site
//      online at a host that builds it (its own cases: test-host-scaleway-build.mjs);
//   5. the admin's installation names the password window's file in .gitignore at once, so that
//      choosing the password at the end of /bootstrap leaves no commit after the one online.
// No network, no key, no project: a temporary folder, a facade and a fetch that are stand-ins.
//
//   node tests/test-auth-url.mjs

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WORK = mkdtempSync(join(tmpdir(), "hv-auth-url-"));
process.env.HYPERVIBE_STACK_HOME = join(WORK, "home");
delete process.env.HYPERVIBE_STACK_HOST;
const load = (...rel) => import(pathToFileURL(join(ROOT, ...rel)).href);
const read = (...rel) => readFileSync(join(ROOT, ...rel), "utf8").replace(/\r\n/g, "\n");
// The three harnesses hold this recette. An administrator's installs no sign-in in a project (no
// setup-auth-*.mjs, no admin-password.mjs), a collaborator's has neither /add-domain nor
// /update-hypervibe-code: what a harness does not ship is not read there, and the last line counts it.
const has = (...rel) => existsSync(join(ROOT, ...rel));
const notHere = [];
const whenShipped = (rel) => (has(...rel.split("/")) ? true : (notHere.push(rel), false));

let checks = 0;
let failures = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? `   (${String(detail).slice(0, 500)})` : ""}`);
}

/** A project's folder: with the sign-in library or without. */
function project(name, { signIn = true } = {}) {
  const dir = join(WORK, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, dependencies: signIn ? { next: "15.5.28", "next-auth": "5.0.0-beta.32" } : { next: "15.5.28" } }));
  return dir;
}

/** A stand-in for the host's facade: what the host holds, and every call it received. */
function fakeFacade({ vars = [], address = "https://site-abc.functions.fnc.fr-par.scw.cloud", listCode = 0, setCode = 0, addressCode = 0 } = {}) {
  const calls = [];
  const held = vars.map((v) => ({ ...v }));
  const run = async (argv, stdin) => {
    calls.push({ argv, stdin });
    const [verb, sub] = argv;
    if (verb === "vars" && sub === "list") return listCode === 0 ? { code: 0, out: { vars: held } } : { code: listCode, out: { error: "the vault is closed" } };
    if (verb === "address") return addressCode === 0 && address ? { code: 0, out: { url: address, aliases: [address] } } : { code: addressCode || 4, out: { error: "This site has no production address yet: it was never deployed to production." } };
    if (verb === "vars" && sub === "set") {
      if (setCode !== 0) return { code: setCode, out: { error: "the host refused" } };
      const environments = argv[argv.indexOf("--environments") + 1].split(",");
      for (const line of String(stdin).split("\n").filter(Boolean)) held.push({ name: line.slice(0, line.indexOf("=")), environments, secret: true });
      return { code: 0, out: { written: environments } };
    }
    return { code: 1, out: { error: `unexpected: ${argv.join(" ")}` } };
  };
  return { run, calls, held, sets: () => calls.filter((c) => c.argv[0] === "vars" && c.argv[1] === "set") };
}
const PROJECT = { needs: "project", host: "Un hébergeur à conteneur" };
const PLATFORM = { needs: "host", host: "Une plateforme reconnue" };

try {
  const A = await load("scripts", "_auth-url.mjs");

  // ─── 1. What each host declares ─────────────────────────────────────────────
  console.log("── What each host declares ──");
  const contract = await load("scripts", "host", "contract.mjs");
  check("the contract asks every host whether the sign-in knows the site's address there by itself", typeof contract.IMPLICIT.signInAddress === "string" && /AUTH_URL/.test(contract.IMPLICIT.signInAddress) && /signInAddress \(amended 20\/11\/2026/.test(read("scripts", "host", "contract.mjs")));
  const providers = join(ROOT, "scripts", "host", "providers");
  const declared = {};
  for (const p of readdirSync(providers).filter((n) => existsSync(join(providers, n, "index.mjs"))).sort()) {
    declared[p] = A.signInAddressOf((await load("scripts", "host", "providers", p, "index.mjs")).meta);
    check(`${p} answers it: the platform does, or the project must`, declared[p] === "host" || declared[p] === "project", String(declared[p]));
  }
  check("the default host tells the sign-in by itself, the one that runs a container does not", declared.vercel === "host" && declared.scaleway === "project", JSON.stringify(declared));
  check("a module that says nothing, or something else, is not read as either", [undefined, {}, { implicit: {} }, { implicit: { signInAddress: "yes" } }, { implicit: { signInAddress: true } }].every((m) => A.signInAddressOf(m) === null));
  const bare = project("declares");
  const told = await A.hostSignInAddress(bare);
  check("the project's host is read from its module, without a key (the default stack here)", told.needs === "host" && typeof told.host === "string", JSON.stringify(told));

  // ─── 2. The site is given its address, where it must be ─────────────────────
  console.log("\n── The site is given its address, where it must be ──");
  const dir = project("site");
  {
    const f = fakeFacade();
    const r = await A.ensureAuthUrl({ projectDir: dir, run: f.run, declaration: PROJECT });
    const set = f.sets()[0];
    check("where the project must: AUTH_URL written at the host with the address READ there", r.status === "written" && r.url === "https://site-abc.functions.fnc.fr-par.scw.cloud" && f.sets().length === 1 && set.stdin === "AUTH_URL=https://site-abc.functions.fnc.fr-par.scw.cloud\n", JSON.stringify({ r, set }));
    check("... for production only: a preview has one address per branch, and development trusts the request", set.argv.join(" ") === `vars set --environments production --project-dir ${dir}` && JSON.stringify(r.environments) === '["production"]' && r.activeAfter === "next-deployment", set.argv.join(" "));
    check("... the value goes on the standard input, never in the arguments", !set.argv.some((a) => /AUTH_URL=|https:/.test(a)));
    const again = await A.ensureAuthUrl({ projectDir: dir, run: f.run, declaration: PROJECT });
    check("... once there, it is left as it is: asked again, nothing is written", again.status === "present" && f.sets().length === 1, JSON.stringify(again));
  }
  {
    const f = fakeFacade();
    const r = await A.ensureAuthUrl({ projectDir: dir, run: f.run, declaration: PLATFORM });
    check("where the platform tells the sign-in itself (the default stack): nothing is written, and the host is not even asked", r.status === "not-needed" && f.calls.length === 0, JSON.stringify({ r, calls: f.calls.length }));
    const none = await A.ensureAuthUrl({ projectDir: project("vitrine", { signIn: false }), run: f.run, declaration: PROJECT });
    check("a project without a sign-in gets nothing, and the host is not asked", none.status === "no-sign-in" && f.calls.length === 0, JSON.stringify(none));
    const unknown = await A.ensureAuthUrl({ projectDir: dir, run: f.run, declaration: { needs: null, host: null } });
    check("a host whose module says nothing: nothing is written, and it is said with the gesture", unknown.status === "unknown-host" && /--write/.test(unknown.next ?? "") && f.calls.length === 0, JSON.stringify(unknown));
  }
  {
    const f = fakeFacade({ address: "https://www.exemple.fr/accueil?x=1" });
    const r = await A.ensureAuthUrl({ projectDir: dir, run: f.run, declaration: PROJECT });
    check("a domain of the person's is the address when the host gives it, and only its origin is written (a path there would be read as the sign-in's own routes' prefix)", r.status === "written" && r.url === "https://www.exemple.fr" && f.sets()[0].stdin === "AUTH_URL=https://www.exemple.fr\n", JSON.stringify(r));
  }
  for (const [label, address] of [["this machine's", "http://localhost:3000"], ["one without https", "http://site.exemple.fr"], ["the address a container listens on", "https://0.0.0.0:8080"], ["one that carries a password", "https://moi:secret@site.exemple.fr"]]) {
    const f = fakeFacade({ address });
    const r = await A.ensureAuthUrl({ projectDir: dir, run: f.run, declaration: PROJECT });
    check(`an address that is ${label} is never written`, r.status === "no-address" && f.sets().length === 0, JSON.stringify(r));
  }
  {
    const f = fakeFacade({ address: null });
    const r = await A.ensureAuthUrl({ projectDir: dir, run: f.run, declaration: PROJECT });
    check("a site never put online has no address yet: nothing is written, and what follows is said", r.status === "no-address" && f.sets().length === 0 && /publish\.mjs/.test(r.next ?? "") && /--write/.test(r.next ?? ""), JSON.stringify(r));
  }
  {
    const f = fakeFacade({ vars: [{ name: "AUTH_URL", environments: ["production"], secret: true }] });
    const moved = await A.ensureAuthUrl({ projectDir: dir, to: "https://www.exemple.fr/", run: f.run, declaration: PROJECT });
    check("the address just chosen for the site (a domain attached) replaces the one in place, without the host's own being read", moved.status === "replaced" && moved.url === "https://www.exemple.fr" && f.sets().length === 1 && !f.calls.some((c) => c.argv[0] === "address"), JSON.stringify(moved));
    const bad = await A.ensureAuthUrl({ projectDir: dir, to: "http://localhost:3000", run: f.run, declaration: PROJECT });
    check("... and one that is not a site online's is refused, nothing written", bad.status === "failed" && bad.step === "address" && f.sets().length === 1, JSON.stringify(bad));
    const f2 = fakeFacade({ vars: [{ name: "AUTH_URL", environments: ["preview"], secret: true }] });
    const r2 = await A.ensureAuthUrl({ projectDir: dir, run: f2.run, declaration: PROJECT });
    check("an AUTH_URL the host holds for another environment is not production's: it is written", r2.status === "written" && f2.sets().length === 1, JSON.stringify(r2));
  }
  {
    const closed = fakeFacade({ listCode: 2 });
    const r = await A.ensureAuthUrl({ projectDir: dir, run: closed.run, declaration: PROJECT });
    check("variables that could not be read (a closed vault): nothing is written, the reason and the gesture are answered", r.status === "failed" && r.step === "list" && r.code === 2 && /closed/.test(r.reason) && /--write/.test(r.next ?? "") && closed.sets().length === 0, JSON.stringify(r));
    const refused = fakeFacade({ setCode: 1 });
    const r2 = await A.ensureAuthUrl({ projectDir: dir, run: refused.run, declaration: PROJECT });
    check("a write the host refused is answered as one, never as done", r2.status === "failed" && r2.step === "set" && !r2.url, JSON.stringify(r2));
    const thrown = await A.ensureAuthUrl({ projectDir: dir, run: async () => { throw new Error("réseau coupé"); }, declaration: PROJECT });
    check("it never throws: an installation is never failed by it", thrown.status === "failed" && /réseau coupé/.test(thrown.reason), JSON.stringify(thrown));
  }
  const helper = read("scripts", "_auth-url.mjs");
  check("the helper never writes the local .env (an AUTH_URL there would send every local sign-in to the site online), and never the variable that trusts a request's headers", !/push-env-vars/.test(helper.replace(/^\s*\/\/.*$/gm, "")) && !/writeFileSync|appendFileSync/.test(helper) && !/AUTH_TRUST_HOST\s*=|trustHost\s*:/.test(helper.replace(/^\s*\/\/.*$/gm, "")));

  // ─── 3. The read of the sign-in online ──────────────────────────────────────
  console.log("\n── The read of the sign-in online ──");
  const answers = (...list) => {
    const seen = [];
    let i = 0;
    const fetchImpl = async (url, init) => {
      seen.push({ url: String(url), redirect: init?.redirect });
      const a = list[Math.min(i, list.length - 1)];
      i += 1;
      if (a instanceof Error) throw a;
      return new Response(a.body ?? "", { status: a.status });
    };
    return { fetchImpl, seen };
  };
  const CONFIG = { status: 500, body: '{"message":"There was a problem with the server configuration. Check the server logs for more information."}' };
  const quick = { tries: 3, pauseMs: 1, timeoutMs: 2000 };
  {
    const f = fakeFacade();
    const a = answers({ status: 200, body: '{"credentials":{"id":"credentials","name":"Credentials"}}' });
    const r = await A.checkSignIn({ projectDir: dir, run: f.run, declaration: PROJECT, ...a, ...quick });
    check("a sign-in that answers: 200 on /api/auth/providers of the address read at the host, and its ways to sign in", r.ok === true && r.status === 200 && r.endpoint === "https://site-abc.functions.fnc.fr-par.scw.cloud/api/auth/providers" && JSON.stringify(r.providers) === '["credentials"]' && a.seen.length === 1 && a.seen[0].redirect === "manual", JSON.stringify(r));
  }
  {
    const f = fakeFacade();
    const a = answers(CONFIG);
    const r = await A.checkSignIn({ projectDir: dir, run: f.run, declaration: PROJECT, ...a, ...quick });
    check("the defect itself: 500 'server configuration' is answered at once (no try will change it), as 'nobody can sign in'", r.ok === false && r.status === 500 && r.reason === "configuration" && /nobody can sign in/.test(r.detail) && a.seen.length === 1, JSON.stringify(r));
    check("... with the gesture: the site was never given its address, so give it, then put it online again", r.atHost === false && /_auth-url\.mjs" --write/.test(r.next) && /publish\.mjs/.test(r.next), r.next);
    const given = fakeFacade({ vars: [{ name: "AUTH_URL", environments: ["production"], secret: true }] });
    const r2 = await A.checkSignIn({ projectDir: dir, run: given.run, declaration: PROJECT, ...answers(CONFIG), ...quick });
    check("... given already: the version online predates it, or the session's secret is missing: put it online again", r2.atHost === true && !/--write/.test(r2.next) && /AUTH_SECRET/.test(r2.next) && /publish\.mjs/.test(r2.next), r2.next);
    const r3 = await A.checkSignIn({ projectDir: dir, url: "https://site.exemple.fr", run: f.run, declaration: PLATFORM, ...answers(CONFIG), ...quick });
    check("... on the default stack the address is never the cause: the session's secret is named", r3.reason === "configuration" && /AUTH_SECRET/.test(r3.next) && !/_auth-url/.test(r3.next), r3.next);
  }
  {
    const f = fakeFacade();
    const waking = answers({ status: 503 }, { status: 503 }, { status: 200, body: "{}" });
    const r = await A.checkSignIn({ projectDir: dir, run: f.run, declaration: PROJECT, ...waking, ...quick });
    check("a site that wakes up (a gateway's 503) is given time: tried again, then read", r.ok === true && waking.seen.length === 3, JSON.stringify(r));
    const down = answers(new Error("getaddrinfo ENOTFOUND"));
    const r2 = await A.checkSignIn({ projectDir: dir, run: f.run, declaration: PROJECT, ...down, ...quick });
    check("a site that cannot be reached is said so, after its tries", r2.ok === false && r2.reason === "unreachable" && down.seen.length === 3 && /ENOTFOUND/.test(r2.next), JSON.stringify(r2));
    const r3 = await A.checkSignIn({ projectDir: dir, run: f.run, declaration: PROJECT, ...answers({ status: 404 }), ...quick });
    check("no such route online: the deployment predates the sign-in", r3.ok === false && r3.reason === "no-route" && r3.status === 404, JSON.stringify(r3));
    const r4 = await A.checkSignIn({ projectDir: dir, run: f.run, declaration: PROJECT, ...answers({ status: 200, body: "<!doctype html><html></html>" }), ...quick });
    check("a page answered in its place is not the sign-in answering", r4.ok === false && r4.reason === "not-the-sign-in", JSON.stringify(r4));
    const way = (origin) => JSON.stringify({ credentials: { id: "credentials", signinUrl: `${origin}/api/auth/signin/credentials`, callbackUrl: `${origin}/api/auth/callback/credentials` } });
    const listening = await A.checkSignIn({ projectDir: dir, run: f.run, declaration: PROJECT, ...answers({ status: 200, body: way("https://0.0.0.0:8080") }), ...quick });
    check("a sign-in that answers but sends people back to the address the server listens on is NOT one that works (what trusting the request's headers alone would give)", listening.ok === false && listening.reason === "other-address" && listening.says === "https://0.0.0.0:8080" && /--write --to https:\/\/site-abc\.functions\.fnc\.fr-par\.scw\.cloud/.test(listening.next), JSON.stringify(listening));
    const former = await A.checkSignIn({ projectDir: dir, url: "https://www.exemple.fr", run: f.run, declaration: PROJECT, ...answers({ status: 200, body: way("https://site-abc.functions.fnc.fr-par.scw.cloud") }), ...quick });
    check("... nor one that still sends back to the site's former address, after a domain was attached", former.ok === false && former.reason === "other-address" && /--write --to https:\/\/www\.exemple\.fr/.test(former.next), JSON.stringify(former));
    const own = await A.checkSignIn({ projectDir: dir, run: f.run, declaration: PROJECT, ...answers({ status: 200, body: way("https://site-abc.functions.fnc.fr-par.scw.cloud") }), ...quick });
    check("... the site's own address is the one that passes", own.ok === true && JSON.stringify(own.providers) === '["credentials"]', JSON.stringify(own));
    const r5 = await A.checkSignIn({ projectDir: dir, run: fakeFacade({ address: null }).run, declaration: PROJECT, ...answers({ status: 200, body: "{}" }), ...quick });
    check("a site without an address is not checked, and it is said", r5.ok === false && r5.reason === "no-address", JSON.stringify(r5));
  }

  // ─── 4. The commands, and who calls them ────────────────────────────────────
  console.log("\n── The commands, and who calls them ──");
  {
    const f = fakeFacade();
    const plan = await A.main(["--project-dir", dir], { run: f.run, declaration: PROJECT });
    check("read only: what the host declares and whether the address is there, nothing written", plan.code === 0 && plan.out.signIn === true && plan.out.needs === "project" && plan.out.atHost === false && f.sets().length === 0, JSON.stringify(plan));
    const wrote = await A.main(["--write", "--project-dir", dir], { run: f.run, declaration: PROJECT });
    check("--write gives the address (exit 0)", wrote.code === 0 && wrote.out.ok === true && wrote.out.status === "written", JSON.stringify(wrote));
    const moved = await A.main(["--write", "--to", "https://www.exemple.fr", "--project-dir", dir], { run: f.run, declaration: PROJECT });
    check("--write --to <address> replaces it (/add-domain)", moved.code === 0 && moved.out.status === "replaced" && moved.out.url === "https://www.exemple.fr", JSON.stringify(moved));
    const empty = await A.main(["--write", "--to", "--project-dir", dir], { run: f.run, declaration: PROJECT });
    check("--to without an address is refused (exit 1), never read as 'the host's own'", empty.code === 1 && empty.out.status === "failed", JSON.stringify(empty));
    const dead = await A.main(["--check", "--project-dir", dir], { run: f.run, declaration: PROJECT, ...answers(CONFIG), ...quick });
    check("--check: a sign-in that does not answer is exit 1, with the gesture", dead.code === 1 && dead.out.ok === false && Boolean(dead.out.next), JSON.stringify(dead));
    const alive = await A.main(["--check", "--project-dir", dir], { run: f.run, declaration: PROJECT, ...answers({ status: 200, body: "{}" }), ...quick });
    check("... one that answers is exit 0", alive.code === 0 && alive.out.ok === true);
    check("an unknown option, or two commands at once, is a usage error (exit 5)", (await A.main(["--force"])).code === 5 && (await A.main(["--write", "--check", "--project-dir", dir])).code === 5 && (await A.main(["--project-dir", join(WORK, "nowhere")])).code === 5);
    const launched = spawnSync(process.execPath, [join(ROOT, "scripts", "_auth-url.mjs"), "--project-dir", bare], { encoding: "utf8", windowsHide: true });
    let said = null;
    try {
      said = JSON.parse(launched.stdout.trim());
    } catch {}
    check("launched as a script: ONE JSON object, and on the default stack nothing is needed", launched.status === 0 && said?.ok === true && said.needs === "host" && !("atHost" in said), launched.stdout + launched.stderr);
  }
  for (const script of ["setup-auth-admin.mjs", "setup-auth-users.mjs"].filter((n) => whenShipped(`scripts/${n}`))) {
    const s = read("scripts", script);
    const pushed = s.indexOf('await step("pushEnvVars", pushEnvVars);');
    const given = s.indexOf('await step("giveSiteAddress", giveSiteAddress);');
    check(`${script} gives the site its address once the session's secret is pushed, and says how it went in its last line`, pushed > 0 && given > pushed && /state\.signInAddress = await ensureAuthUrl\(\{ projectDir: WEB_DIR, webDir: WEB_DIR \}\);/.test(s) && /signInAddress: state\.signInAddress\?\.status \?\? null,/.test(s) && /import \{ ensureAuthUrl \} from "\.\/_auth-url\.mjs";/.test(s));
    check(`... and never writes AUTH_URL itself, nor in the local .env`, !/AUTH_URL=/.test(s) && !/AUTH_TRUST_HOST/.test(s));
  }
  const publishText = read("scripts", "host", "publish.mjs");
  check("the script that puts a site online gives the address BEFORE a deployment to production and reads the sign-in after it", publishText.indexOf("await signIn.ensureAuthUrl(asked)") > 0 && publishText.indexOf("await signIn.ensureAuthUrl(asked)") < publishText.indexOf('await runCli(["deploy"') && publishText.indexOf("await signIn.checkSignIn(") > publishText.indexOf("const w = await waitDeploy(") && /environment === "production" \? await signIn\.ensureAuthUrl\(asked\)/.test(publishText));
  check("... and for a preview, reads its sign-in at the preview's own address, never writing AUTH_URL for it", /checkSignIn\(\{ \.\.\.asked, url: dep\.url, environment: "preview"/.test(publishText));
  check("... and tells every skill to read it before saying anyone can sign in", /When it carries `signIn` with ok false, nobody can sign in on the site online/.test(publishText));
  {
    // The waiter every skill calls where a push deploys: production ready, then the sign-in read.
    const W = await load("scripts", "host", "wait-deploy.mjs");
    const ready = async () => ({ code: 0, out: { status: "ready", host: "x", deployment: { url: "https://site-abc.functions.fnc.fr-par.scw.cloud" } } });
    const f = fakeFacade();
    const reads = answers(CONFIG);
    const signInCheck = { run: f.run, declaration: PROJECT, fetchImpl: reads.fetchImpl, ...quick };
    const w = await W.answerOf(["--project-dir", dir], { waitDeploy: ready, signInCheck, reaches: "direct" });
    check("wait-deploy: production ready and a sign-in that answers 500 is SAID (the deployment's own answer and exit code unchanged)", w.code === 0 && w.out.status === "ready" && w.out.signIn?.ok === false && w.out.signIn.reason === "configuration" && reads.seen.length === 1, JSON.stringify(w.out));
    // A preview (21/11/2026): read at ITS address where the project gives it one (its host says
    // "project"), with the preview's gestures; never where the platform does it itself.
    const readyPreview = async () => ({ code: 0, out: { status: "ready", host: "x", deployment: { url: "https://pv-feat-abc123.functions.fnc.fr-par.scw.cloud" } } });
    const atPreview = reads.seen.length;
    const preview = await W.answerOf(["--project-dir", dir, "--target", "preview"], { waitDeploy: readyPreview, signInCheck, signInDeclaration: PROJECT, reaches: "direct" });
    check("wait-deploy: a preview ready, where the project gives it its address, is read at the preview's own address, with its gestures", preview.out.signIn?.ok === false && preview.out.signIn.environment === "preview" && reads.seen.length === atPreview + 1 && reads.seen.at(-1).url === "https://pv-feat-abc123.functions.fnc.fr-par.scw.cloud/api/auth/providers" && /--environment preview/.test(preview.out.signIn.next ?? "") && !/--write/.test(preview.out.signIn.next ?? ""), JSON.stringify(preview.out));
    const before = reads.seen.length;
    const previewThere = await W.answerOf(["--project-dir", dir, "--target", "preview"], { waitDeploy: readyPreview, signInCheck, signInDeclaration: PLATFORM, reaches: "direct" });
    const failed = await W.answerOf(["--project-dir", dir], { waitDeploy: async () => ({ code: 1, out: { status: "failed" } }), signInCheck, reaches: "direct" });
    const plain = await W.answerOf(["--project-dir", project("vitrine-2", { signIn: false })], { waitDeploy: ready, signInCheck, reaches: "direct" });
    const throughForge = await W.answerOf(["--project-dir", dir], { waitDeploy: ready, signInCheck, reaches: "forge" });
    check("... nothing is read for a preview where the platform gives the address itself (it may close its previews to strangers), a deployment that failed, a project without a sign-in, nor on a machine that reaches the host through the repository", ![previewThere, failed, plain, throughForge].some((r) => "signIn" in r.out) && failed.code === 1 && reads.seen.length === before, JSON.stringify([previewThere.out, failed.out, plain.out, throughForge.out]).slice(0, 300));
    // checkSignIn on a preview, directly: its address is required, its gestures are the preview's.
    const noUrl = await A.checkSignIn({ projectDir: dir, environment: "preview", run: f.run, declaration: PROJECT, ...answers({ status: 200, body: "{}" }), ...quick });
    check("a preview's sign-in is read only at its own address: without one, said, with where to find it", noUrl.ok === false && noUrl.reason === "no-address" && /host\.mjs" previews/.test(noUrl.next ?? ""), JSON.stringify(noUrl));
    const pvWay = JSON.stringify({ credentials: { id: "credentials", callbackUrl: "https://site-abc.functions.fnc.fr-par.scw.cloud/api/auth/callback/credentials" } });
    const pvElsewhere = await A.checkSignIn({ projectDir: dir, environment: "preview", url: "https://pv-feat-abc123.functions.fnc.fr-par.scw.cloud", run: f.run, declaration: PROJECT, ...answers({ status: 200, body: pvWay }), ...quick });
    check("... a preview that sends people back to production's address is not one whose sign-in works: deployed again, never AUTH_URL written", pvElsewhere.ok === false && pvElsewhere.reason === "other-address" && pvElsewhere.environment === "preview" && /--environment preview/.test(pvElsewhere.next) && !/--write/.test(pvElsewhere.next), JSON.stringify(pvElsewhere));
    const pvOk = await A.main(["--check", "--environment", "preview", "--url", "https://pv-feat-abc123.functions.fnc.fr-par.scw.cloud", "--project-dir", dir], { run: f.run, declaration: PROJECT, ...answers({ status: 200, body: "{}" }), ...quick });
    check("... the command reads a preview too (--check --environment preview --url), and refuses --environment with --write: nothing is written for a preview", pvOk.code === 0 && pvOk.out.ok === true && pvOk.out.environment === "preview" && (await A.main(["--write", "--environment", "preview", "--project-dir", dir], { run: f.run, declaration: PROJECT })).code === 5, JSON.stringify(pvOk.out));
    const none = await W.answerOf(["--project-dir", dir], { waitDeploy: ready, signInScript: async () => null, reaches: "direct" });
    check("... and a harness that ships no sign-in script answers as before", none.code === 0 && !("signIn" in none.out));
  }
  {
    // What the skills tell Claude to do with those answers.
    const admin = whenShipped("skills/_setup-auth-admin/SKILL.md") ? read("skills", "_setup-auth-admin", "SKILL.md") : null;
    const users = whenShipped("skills/_setup-auth-users/SKILL.md") ? read("skills", "_setup-auth-users", "SKILL.md") : null;
    for (const [name, text] of [["_setup-auth-admin", admin], ["_setup-auth-users", users]].filter(([, t]) => t !== null)) {
      check(`${name}: what signInAddress means, the gesture where the site has no address yet, and the read of the sign-in online before saying it works`, /`signInAddress`/.test(text) && /`no-address`/.test(text) && /_auth-url\.mjs" --write --project-dir "<WEB_DIR>"/.test(text) && /_auth-url\.mjs" --check --project-dir "<WEB_DIR>"/.test(text) && /"signInAddress":"not-needed"/.test(text));
      check(`... never AUTH_URL in .env, never the variable or the option that trusts a request's headers`, /Never write `AUTH_URL` in `\.env`/i.test(text) && /never set `AUTH_TRUST_HOST` nor `trustHost`/.test(text));
    }
    if (admin !== null && users !== null) check("_setup-auth-admin counts its sub-steps as the script has them", new RegExp(`The script chains ${(read("scripts", "setup-auth-admin.mjs").match(/^await step\(/gm) ?? []).length} sub-steps`).test(admin) && new RegExp(`The script runs ${(read("scripts", "setup-auth-users.mjs").match(/^await step\(/gm) ?? []).length} sub-steps`).test(users));
    const boot = whenShipped("skills/bootstrap/SKILL.md") ? read("skills", "bootstrap", "SKILL.md") : "";
    const works = boot.indexOf("Your admin password works");
    if (boot) check("/bootstrap reads that the sign-in answers online BEFORE saying the admin password works, and says what to do when it does not", works > 0 && boot.lastIndexOf("read that the sign-in answers online", works) > 0 && works - boot.lastIndexOf("read that the sign-in answers online", works) < 700 && /With `ok: false`, nobody can sign in on the site online, whatever the password/.test(boot));
    const domain = whenShipped("skills/add-domain/SKILL.md") ? read("skills", "add-domain", "SKILL.md") : "";
    if (domain) check("/add-domain moves the sign-in's address with the site's, before the redeployment", /_auth-url\.mjs" --write --to "https:\/\/(?:<domain>|\$DOMAIN)" --project-dir "(?:<WEB_DIR>|\$WEB_DIR)"/.test(domain) && domain.indexOf("--write --to") < domain.indexOf("A variable at the host only takes effect on the **next** build"));
    const clean = whenShipped("skills/clean/SKILL.md") ? read("skills", "clean", "SKILL.md") : "";
    if (clean) check("/clean never offers to remove the variable the sign-in reads: the project's code does not read it, the library does", /`AUTH_URL` and `AUTH_SECRET` by the sign-in library[^\n]*never a candidate while the project has `next-auth`/.test(clean));
    const update = whenShipped("skills/update-hypervibe-code/SKILL.md") ? read("skills", "update-hypervibe-code", "SKILL.md") : "";
    if (update) check("/update-hypervibe-code offers the repair to a project made before: read, said in plain words, written on a yes, put online again, read again", /^## Step 3h - Give the current project's sign-in the site's address$/m.test(update) && update.indexOf("## Step 3h") < update.indexOf("## Step 4 - Wrap up") && /`needs: "project"` and `atHost: false`/.test(update) && /on the person's yes/.test(update) && /_auth-url\.mjs" --write --project-dir "<web-dir>"/.test(update) && /_auth-url\.mjs" --check --project-dir "<web-dir>"/.test(update));
  }
  const templates = [];
  (function walk(d) {
    for (const n of readdirSync(d, { withFileTypes: true })) {
      if (n.isDirectory()) walk(join(d, n.name));
      else if (/\.(ts|tsx|mjs|js|json)$/.test(n.name)) templates.push(join(d, n.name));
    }
  })(join(ROOT, "templates"));
  const trusting = templates.filter((f) => /trustHost\s*:|AUTH_TRUST_HOST/.test(readFileSync(f, "utf8")));
  check("no template makes the sign-in believe a request's own headers (trustHost, AUTH_TRUST_HOST): the address is the one read at the host", trusting.length === 0, trusting.join(", "));

  // ─── 5. The password window's file, ignored from the installation on ────────
  console.log("\n── The password window's file, ignored from the installation on ──");
  if (whenShipped("scripts/admin-password.mjs")) {
    const P = await load("scripts", "admin-password.mjs");
    const app = project("admin");
    const first = P.ensureStageIgnored(app);
    check("a project without a .gitignore gets one that names the window's file", first.added === true && readFileSync(join(app, ".gitignore"), "utf8") === `${P.STAGE_FILE}\n`, JSON.stringify(first));
    check("asked again, nothing changes", P.ensureStageIgnored(app).added === false && readFileSync(join(app, ".gitignore"), "utf8") === `${P.STAGE_FILE}\n`);
    writeFileSync(join(app, ".gitignore"), "node_modules\n.env");
    P.ensureStageIgnored(app);
    check("the line is added after what is there, a missing last line break mended", readFileSync(join(app, ".gitignore"), "utf8") === `node_modules\n.env\n${P.STAGE_FILE}\n`);
    const admin = read("scripts", "setup-auth-admin.mjs");
    check("the admin's installation names it BEFORE its variables are pushed: it leaves with the commit of the sign-in, never in one of its own after the site is online", admin.indexOf('await step("ignorePasswordFile", ignorePasswordFile);') > 0 && admin.indexOf('await step("ignorePasswordFile", ignorePasswordFile);') < admin.indexOf('await step("pushEnvVars", pushEnvVars);') && /const r = ensureStageIgnored\(WEB_DIR\);/.test(admin));
    check("... and the window still adds it where an older project lacks it", /l\.trim\(\) === file/.test(read("scripts", "vault", "interactive.mjs")));
  }
} finally {
  rmSync(WORK, { recursive: true, force: true });
}

if (notHere.length) console.log(`\nNot shipped by this harness, so not read here: ${notHere.join(", ")}`);
console.log(`\n${checks - failures}/${checks} verifications`);
process.exitCode = failures ? 1 : 0;
