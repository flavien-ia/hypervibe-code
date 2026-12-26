#!/usr/bin/env node
// _auth-url.mjs - The site's address, GIVEN to the sign-in library where the site's host does not
// tell it by itself, and the read that says whether the sign-in answers online.
//
// The sign-in library the harness installs (Auth.js, next-auth 5) answers 500 to every one of its
// routes in production ("There was a problem with the server configuration") unless it is told the
// site's address (AUTH_URL), or runs on a platform it recognises by itself (@auth/core,
// setEnvDefaults: `trustHost` is AUTH_URL, AUTH_TRUST_HOST, the variable of a platform it knows,
// else "not in production"). And a site served by its own Next.js server, in a container, reads every request as
// asked at the address the server listens on (https://0.0.0.0:8080/..., next-server.js,
// attachRequestMeta), never the one the visitor typed: the addresses the sign-in sends people back
// to are then built on it, unless AUTH_URL says the site's (next-auth, reqWithEnvURL). Read in
// their code on 20/11/2026 (@auth/core 0.41.3, next-auth 5.0.0-beta.32, next 15.5.28), after the
// first real /bootstrap on a host that runs a container: the site was online, its admin space
// closed as it should, and every route of the sign-in answered 500.
//
// So, where the host's module says the project must (meta.implicit.signInAddress "project",
// scripts/host/contract.mjs), the site is given AUTH_URL at its host, for production: the address
// READ at the host (rule 5: a domain of the person's when one is ready, else the host's own), never
// one a request's headers say. Not AUTH_TRUST_HOST: that one makes the library believe the
// request's own headers, which the visitor writes wherever a gateway does not overwrite them, and
// leaves the addresses built on the server's own. Never in the local .env: in development the
// library trusts the request, and an AUTH_URL there would send every local sign-in to the site
// online. Never where the host does it itself (the default stack): nothing changes there.
//
// A preview has one address per branch and one set of values for all of them: AUTH_URL is written
// here for production only, and each preview receives its OWN address from its deployment, in its
// container's variables (21/11/2026: the host module does it, in its build and its CI). The read
// online works on a preview too (--environment preview,
// with its address): its gestures are then the preview's.
//
//   import { ensureAuthUrl, checkSignIn } from "./_auth-url.mjs";
//
//   node _auth-url.mjs [--project-dir <d>] [--web-dir <d>]
//       Read only: whether the project has a sign-in, what its host declares, and whether AUTH_URL
//       is at the host for production. {ok, signIn, needs, host, variable, atHost}
//   node _auth-url.mjs --write [--to https://<address>] [--project-dir <d>] [--web-dir <d>]
//       Gives the site its address where it must be given and is not there yet. --to: the address
//       just chosen (/add-domain), written even over the one in place.
//       {ok, status: "written" | "replaced" | "present" | "not-needed" | "no-sign-in" |
//        "no-address" | "unknown-host" | "failed", url?, activeAfter?, reason?, next?}
//   node _auth-url.mjs --check [--url https://<address>] [--environment preview] [--project-dir <d>] [--web-dir <d>]
//       Reads <the site's address>/api/auth/providers online: 200 and the list of the ways to sign
//       in, each sending people back to the site's own address, or what it answered and the
//       gesture that follows. A preview: --environment preview with its address (--url, which
//       `host.mjs previews` gives, or `url` in the answer of its deployment).
//       {ok, status, endpoint, environment?, providers?, reason?, says?, next?}
//
// One JSON object on stdout, never a value of a secret (the site's address is public).
// Exit codes: 0 = done, or nothing to do; 1 = not done, or the sign-in does not answer; 5 = usage.

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const AUTH_URL_VAR = "AUTH_URL";
/** The route read online: it answers the ways to sign in, needs no cookie and changes nothing. */
export const SIGN_IN_ROUTE = "/api/auth/providers";
const SELF = "scripts/_auth-url.mjs";

/** What a host module declares of the site's address for the sign-in: "host" (the platform does
 *  it), "project" (the site is given its address), or null when the module says nothing: nothing
 *  is written then, and it is said. */
export function signInAddressOf(meta) {
  const said = meta?.implicit?.signInAddress;
  return said === "host" || said === "project" ? said : null;
}

/** What the project's host declares, from its module (no key is read). */
export async function hostSignInAddress(projectDir = ".") {
  try {
    const { loadModule } = await import("./stack/resolve.mjs");
    const { module } = await loadModule("host", { projectDir });
    return { needs: signInAddressOf(module?.meta), host: typeof module?.meta?.displayName === "string" ? module.meta.displayName : null };
  } catch {
    return { needs: null, host: null };
  }
}

/** Whether the project has the sign-in library: read in its package.json, nothing else. */
export function hasSignIn(webDir = ".") {
  try {
    const pkg = JSON.parse(readFileSync(join(webDir, "package.json"), "utf8"));
    return Boolean(pkg?.dependencies?.["next-auth"] ?? pkg?.devDependencies?.["next-auth"]);
  } catch {
    return false;
  }
}

/** An address a site online can be given: https, a name that is not this machine's, and nothing
 *  after the name (the library reads a path there as its own routes' prefix). Its origin, or null. */
export function siteOrigin(address) {
  try {
    const u = new URL(String(address ?? "").trim());
    if (u.protocol !== "https:" || u.username || u.password) return null;
    if (/^(localhost|127\.|0\.0\.0\.0$|\[?::1\]?$)/i.test(u.hostname) || !u.hostname.includes(".")) return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** The host's facade, in this process: {code, out}. `stdin`: the KEY=VALUE lines of `vars set`. */
async function facade(argv, stdin) {
  const { runCli } = await import("./host/host.mjs");
  return runCli(argv, stdin === undefined ? {} : { stdin });
}

const said = (r) => String(r?.out?.error ?? r?.out?.reason ?? `the host's facade answered ${r?.code}`).slice(0, 300);

/** Whether AUTH_URL is at the host for production: true, false, or null when it could not be read. */
async function atHost(projectDir, run) {
  const listed = await run(["vars", "list", "--project-dir", projectDir]);
  if (listed.code !== 0 || !Array.isArray(listed.out?.vars)) return { known: null, reason: said(listed), code: listed.code };
  return { known: listed.out.vars.some((v) => v?.name === AUTH_URL_VAR && (v.environments ?? []).includes("production")) };
}

/**
 * Gives the site its address where its host says the project must, for production only. Never
 * throws, never fails what calls it: what it could not do is answered, with the gesture that follows.
 * `to`: the address just chosen for the site (a domain attached), written even over the one in
 * place; without it, an AUTH_URL already at the host is left as it is (its value is never read).
 * @param {{projectDir?: string, webDir?: string, to?: string|null, run?: Function, declaration?: object}} [o]
 *   `run`, `declaration`: recettes only.
 */
export async function ensureAuthUrl({ projectDir = ".", webDir = projectDir, to = null, run = facade, declaration = null } = {}) {
  const again = `node "<the plugin>/${SELF}" --write --project-dir "${projectDir}"`;
  try {
    if (!hasSignIn(webDir)) return { status: "no-sign-in" };
    const { needs, host } = declaration ?? (await hostSignInAddress(projectDir));
    if (needs === "host") return { status: "not-needed", host };
    if (needs !== "project") {
      return { status: "unknown-host", host, next: `This project's host could not be told, or its module does not say whether the sign-in knows the site's address there: nothing was written. Once the host is known: ${again}` };
    }
    let address = null;
    if (to !== null) {
      address = siteOrigin(to);
      if (!address) return { status: "failed", step: "address", host, reason: `"${String(to).slice(0, 120)}" is not an address a site online can be given (https, a public name, nothing after it): nothing was written.` };
    }
    const now = await atHost(projectDir, run);
    if (now.known === null) return { status: "failed", step: "list", host, reason: now.reason, code: now.code, next: `The site's variables could not be read at its host: nothing was written. Then: ${again}` };
    if (now.known && !address) return { status: "present", host };
    if (!address) {
      const read = await run(["address", "--project-dir", projectDir]);
      address = read.code === 0 ? siteOrigin(read.out?.url) : null;
      if (!address) {
        return { status: "no-address", host, next: `The site has no production address yet (it was never put online): nothing was written. It is written by itself before the next publication (scripts/host/publish.mjs), or by: ${again}` };
      }
    }
    const set = await run(["vars", "set", "--environments", "production", "--project-dir", projectDir], `${AUTH_URL_VAR}=${address}\n`);
    if (set.code !== 0) return { status: "failed", step: "set", host, reason: said(set), code: set.code, next: `${AUTH_URL_VAR} could not be written at the host. Then: ${again}` };
    return { status: now.known ? "replaced" : "written", url: address, host, variable: AUTH_URL_VAR, environments: ["production"], activeAfter: "next-deployment" };
  } catch (e) {
    return { status: "failed", step: "unexpected", reason: String(e?.message ?? e).slice(0, 300), next: again };
  }
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * Whether the sign-in answers on the site online: ONE read of SIGN_IN_ROUTE, which needs no cookie
 * and changes nothing. A site asleep is given time to wake (a few tries); an answer that will not
 * change by itself (the library refusing its configuration, no such route) is answered at once.
 * `environment` "preview": a preview, read at its own address (`url`, required), whose gestures are
 * the preview's (its address comes with its deployment, never from AUTH_URL at the host).
 * @param {{projectDir?: string, webDir?: string, url?: string|null, environment?: "production"|"preview",
 *          run?: Function, fetchImpl?: Function, tries?: number, pauseMs?: number, timeoutMs?: number,
 *          declaration?: object}} [o]
 */
export async function checkSignIn({ projectDir = ".", webDir = projectDir, url = null, environment = "production", run = facade, fetchImpl = globalThis.fetch, tries = 4, pauseMs = 5000, timeoutMs = 20000, declaration = null } = {}) {
  const preview = environment === "preview";
  if (!["production", "preview"].includes(environment)) return { ok: false, reason: "environment", next: `--environment is production or preview, not "${String(environment).slice(0, 40)}".` };
  if (preview && url === null) return { ok: false, environment, reason: "no-address", next: `A preview is read at its own address: give it with --url (node "<the plugin>/scripts/host/host.mjs" previews --project-dir "${projectDir}" lists them).` };
  const base = url === null ? null : siteOrigin(url);
  if (url !== null && !base) return { ok: false, reason: "address", next: `"${String(url).slice(0, 120)}" is not the address of a site online.` };
  const tagged = (r) => (preview ? { ...r, environment } : r);
  const result = await readSignIn({ projectDir, base, preview, run, fetchImpl, tries, pauseMs, timeoutMs, declaration });
  return tagged(result);
}

/** checkSignIn's read, once its address is settled (`base`, or null: production's, read at the host). */
async function readSignIn({ projectDir, base: given, preview, run, fetchImpl, tries, pauseMs, timeoutMs, declaration }) {
  let base = given;
  // What a preview's gestures are: deployed again, by the project's own way, never AUTH_URL at the host.
  const againPreview = `put the preview online again (node "<the plugin>/scripts/host/publish.mjs" --environment preview --project-dir "${projectDir}", or the project's own way: its deployment gives the preview its own address), then run this check again with --environment preview --url <its address>`;
  if (!base) {
    let read = null;
    try {
      read = await run(["address", "--project-dir", projectDir]);
    } catch (e) {
      read = { code: 1, out: { error: String(e?.message ?? e) } };
    }
    base = read.code === 0 ? siteOrigin(read.out?.url) : null;
    if (!base) return { ok: false, reason: "no-address", next: `The site's address could not be read at its host (${said(read)}): the sign-in was not checked. Put the site online first, then run this again.` };
  }
  const endpoint = `${base}${SIGN_IN_ROUTE}`;
  let last = { ok: false, endpoint, reason: "unreachable" };
  for (let attempt = 1; attempt <= Math.max(1, tries); attempt += 1) {
    if (attempt > 1) await pause(pauseMs);
    let res;
    try {
      res = await fetchImpl(endpoint, { redirect: "manual", headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      last = { ok: false, endpoint, reason: "unreachable", detail: String(e?.message ?? e).slice(0, 200) };
      continue;
    }
    const text = await res.text().catch(() => "");
    if (res.status === 200) {
      let ways = null;
      try {
        ways = JSON.parse(text);
      } catch {
        ways = null;
      }
      if (ways && typeof ways === "object" && !Array.isArray(ways)) {
        // Each way to sign in says the address the library sends people back to: it must be the
        // site's. Another one (the address the server listens on, the site's former address after
        // a domain was attached) answers 200 here and still breaks every sign-in.
        const elsewhere = Object.values(ways)
          .map((w) => {
            try {
              return new URL(String(w?.callbackUrl ?? "")).origin;
            } catch {
              return null;
            }
          })
          .find((o) => o !== null && o !== base);
        if (!elsewhere) return { ok: true, status: 200, endpoint, providers: Object.keys(ways) };
        return {
          ok: false,
          status: 200,
          endpoint,
          reason: "other-address",
          says: elsewhere,
          detail: `the sign-in answers, but sends people back to ${elsewhere} instead of ${base}: nobody stays signed in on the ${preview ? "preview" : "site"}`,
          next: preview
            ? `The preview was deployed before its deployment gave it its own address (an earlier version of the harness), or AUTH_URL is set by hand among the previews' values: ${againPreview}.`
            : `Give the site its address, then put it online again: node "<the plugin>/${SELF}" --write --to ${base} --project-dir "${projectDir}", then node "<the plugin>/scripts/host/publish.mjs" --project-dir "${projectDir}" (or the project's own way), then run this check again.`,
        };
      }
      return { ok: false, status: 200, endpoint, reason: "not-the-sign-in", next: `${endpoint} answers a page, not the sign-in's own answer: the route src/app/api/auth/[...nextauth]/route.ts is missing from what is online, or something answers before it (a middleware, a redirect).` };
    }
    if (res.status === 500 && /server configuration/i.test(text) && preview) {
      return {
        ok: false,
        status: 500,
        endpoint,
        reason: "configuration",
        detail: "the sign-in library refuses its configuration on this preview: nobody can sign in on it, whatever the password",
        next: `Either the preview was deployed before its deployment gave it its own address (an earlier version of the harness), or AUTH_SECRET is missing among the previews' values (node "<the plugin>/scripts/host/host.mjs" vars list --project-dir "${projectDir}" names what the host holds for each environment, never a value: push it from .env without showing it). Then ${againPreview}.`,
      };
    }
    if (res.status === 500 && /server configuration/i.test(text)) {
      const { needs, host } = declaration ?? (await hostSignInAddress(projectDir));
      const given = needs === "project" ? (await atHost(projectDir, run).catch(() => ({ known: null }))).known : null;
      const publish = `put the site online again (node "<the plugin>/scripts/host/publish.mjs" --project-dir "${projectDir}", or the project's own way), then run this check again`;
      const next =
        needs === "project" && given === false
          ? `At ${host ?? "this host"} the site must be given its address and has not been: node "<the plugin>/${SELF}" --write --project-dir "${projectDir}", then ${publish}.`
          : needs === "project"
            ? `${AUTH_URL_VAR} ${given === true ? "is at the host" : "could not be read at the host"}: the version online was built before it was written, or AUTH_SECRET is missing there (node "<the plugin>/scripts/host/host.mjs" vars list --project-dir "${projectDir}" names what the host holds, never a value). If both are there, ${publish}.`
            : `AUTH_SECRET is probably missing at the host for production (node "<the plugin>/scripts/host/host.mjs" vars list --project-dir "${projectDir}" names what the host holds, never a value): push it again from .env without showing it, then ${publish}.`;
      return { ok: false, status: 500, endpoint, reason: "configuration", detail: "the sign-in library refuses its configuration online: nobody can sign in, whatever the password", ...(needs ? { needs } : {}), ...(given === null ? {} : { atHost: given }), next };
    }
    if (res.status === 404) {
      return { ok: false, status: 404, endpoint, reason: "no-route", next: "The sign-in's route is not in what is online: the last deployment predates the sign-in, or failed. Put the site online again, then run this check again." };
    }
    // Anything else (a gateway's 502 or 503 while the site wakes, a redirect): tried again.
    last = { ok: false, status: res.status, endpoint, reason: "unexpected", next: `${endpoint} answered ${res.status}: read the site's logs at its host, then run this check again.` };
  }
  if (last.reason === "unreachable") last.next = `${endpoint} could not be reached${last.detail ? ` (${last.detail})` : ""}: check the address, then run this check again.`;
  return last;
}

function option(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined;
}

const USAGE = "Usage: _auth-url.mjs [--write [--to https://<address>] | --check [--url https://<address>] [--environment production|preview]] [--project-dir <the project's folder>] [--web-dir <the app's folder>]";

/** @param {string[]} argv  @param {object} [inject] recettes only: `run`, `fetchImpl`, `declaration`, `tries`, `pauseMs` */
export async function main(argv, inject = {}) {
  const known = new Set(["--write", "--check", "--to", "--url", "--environment", "--project-dir", "--web-dir"]);
  const flags = argv.filter((a) => a.startsWith("--"));
  if (flags.some((f) => !known.has(f)) || (argv.includes("--write") && argv.includes("--check"))) return { code: 5, out: { ok: false, error: USAGE } };
  // AUTH_URL is written for production only: a preview receives its own from its deployment.
  if (argv.includes("--environment") && !argv.includes("--check")) return { code: 5, out: { ok: false, error: `${USAGE} (--environment goes with --check: a preview receives its own address from its deployment, nothing is written for it)` } };
  const projectDir = resolve(option(argv, "--project-dir") ?? process.cwd());
  const webDir = resolve(option(argv, "--web-dir") ?? projectDir);
  if (!existsSync(join(webDir, "package.json"))) return { code: 5, out: { ok: false, error: `${USAGE} (no package.json in ${webDir})` } };
  if (argv.includes("--write")) {
    const to = argv.includes("--to") ? (option(argv, "--to") ?? "") : null;
    const out = await ensureAuthUrl({ projectDir, webDir, to, ...inject });
    return { code: out.status === "failed" ? 1 : 0, out: { ok: out.status !== "failed", ...out } };
  }
  if (argv.includes("--check")) {
    const url = argv.includes("--url") ? (option(argv, "--url") ?? "") : null;
    const environment = argv.includes("--environment") ? (option(argv, "--environment") ?? "") : "production";
    const out = await checkSignIn({ projectDir, webDir, url, environment, ...inject });
    return { code: out.ok ? 0 : 1, out };
  }
  const signIn = hasSignIn(webDir);
  const { needs, host } = inject.declaration ?? (await hostSignInAddress(projectDir));
  let given = null;
  if (signIn && needs === "project") given = (await atHost(projectDir, inject.run ?? facade).catch(() => ({ known: null }))).known;
  return { code: 0, out: { ok: true, signIn, needs, host, variable: AUTH_URL_VAR, ...(needs === "project" && signIn ? { atHost: given } : {}) } };
}

// ─── Launched as a script, or imported ────────────────────────────────────────
// Node gives a module its real path and keeps in argv[1] the path as it was typed. Compared as
// they come, the two differ as soon as the plugin is reached through a symbolic link (macOS's
// temporary folder, a ~/.claude kept by a configuration repository): the script then did
// nothing and exited 0, "I could not" read as "nothing to report" (3.3.9).
// Both are read to their real path. The same block in every script, held by
// tests/test-entry-point.mjs.
import { realpathSync as realPathOf } from "node:fs";
import { fileURLToPath as pathOfUrl } from "node:url";
function launchedDirectly() {
  try {
    if (!process.argv[1]) return false;
    const self = realPathOf(pathOfUrl(import.meta.url));
    const launched = realPathOf(process.argv[1]);
    return process.platform === "win32" ? self.toLowerCase() === launched.toLowerCase() : self === launched;
  } catch {
    return false;
  }
}

if (launchedDirectly()) {
  const { code, out } = await main(process.argv.slice(2));
  process.stdout.write(`${JSON.stringify(out)}\n`);
  // exitCode, never exit(): on Windows, exiting within milliseconds of an HTTPS answer trips a
  // libuv assertion, and the process reports 127 instead of its real code.
  process.exitCode = code;
}
