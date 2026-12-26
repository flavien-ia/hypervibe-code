#!/usr/bin/env node
// test-client-ip.mjs - The visitor's address, read where the project's host gives it (review of
// 19/11/2026).
//
// Every count per address of a project (the sign-in, the 6-digit code, the public procedures of
// tRPC, the contact form) took the FIRST value of x-forwarded-for. At a host that adds its own
// value after what the visitor sent, that one is the visitor's to write: another value at each
// request started a new count each time, and the limit on the administrator's password, on the
// code and on sign-up was no limit. And a request without the header fell in one count named
// "unknown": five attempts of anyone closed the sign-in for everyone. This recette holds the fix:
//   1. each host module declares where a request carries its visitor's address (meta.clientAddress),
//      and the harness reads it without a key;
//   2. the project's file (templates/security/client-ip.ts), RUN as the project runs it: the value
//      the host declares and no other, a private address read as none, an IPv6 visitor counted as
//      its /64, no shared count of five without an address, a count per account spread so that one
//      address never closes it for the others;
//   3. scripts/_client-ip.mjs writes the file once, rewrites it for another host while it is still
//      as the harness wrote it, and never when it was edited by hand;
//   4. no template, and no script that writes code into a project, reads x-forwarded-for by itself
//      any more, nor names a count "unknown".
// No network, no project: temporary folders and the harness's own files.
//
//   node tests/test-client-ip.mjs

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WORK = mkdtempSync(join(tmpdir(), "hv-client-ip-"));
const load = (...rel) => import(pathToFileURL(join(ROOT, ...rel)).href);

let checks = 0;
let failures = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${!ok && detail ? `   (${String(detail).slice(0, 500)})` : ""}`);
}

try {
  const C = await load("scripts", "_client-ip.mjs");

  // ─── 1. What each host declares ─────────────────────────────────────────────
  console.log("── What each host declares ──");
  const hosts = readdirSync(join(ROOT, "scripts", "host", "providers")).filter((p) => existsSync(join(ROOT, "scripts", "host", "providers", p, "index.mjs"))).sort();
  const declared = {};
  for (const p of hosts) {
    const mod = await load("scripts", "host", "providers", p, "index.mjs");
    declared[p] = C.clientAddressOf(mod.meta);
    check(`${p} declares where a request carries its visitor's address: one header, and which of its values`, declared[p].declared === true && /^[a-z0-9-]+$/.test(declared[p].header) && ["first", "last"].includes(declared[p].take), JSON.stringify(mod.meta.clientAddress));
  }
  check("a host that overwrites the header gives its first value, one that adds its own after the visitor's gives the last", declared.vercel?.take === "first" && declared.scaleway?.take === "last", JSON.stringify(declared));
  const nothing = C.clientAddressOf({ displayName: "Ailleurs" });
  check("a host that declares nothing gets the last value of x-forwarded-for, never the first", nothing.declared === false && nothing.header === "x-forwarded-for" && nothing.take === "last");
  check("a declaration that is not one is not read: a header's name with a line break, a third position", [{ header: "x-real-ip\nx", take: "first" }, { header: "x-real-ip", take: "second" }, { header: "X-Real-IP", take: "first" }, "x-real-ip"].every((d) => C.clientAddressOf({ clientAddress: d }).declared === false));
  check("the contract says the field", /clientAddress\s+\(optional, amended 19\/11\/2026/.test(readFileSync(join(ROOT, "scripts", "host", "contract.mjs"), "utf8")));
  const home = join(WORK, "home");
  for (const p of hosts) {
    const dir = join(WORK, `projet-${p}`);
    mkdirSync(join(dir, ".hypervibe"), { recursive: true });
    writeFileSync(join(dir, ".hypervibe", "stack.json"), JSON.stringify({ host: p }));
    const r = spawnSync(process.execPath, [join(ROOT, "scripts", "_client-ip.mjs"), "--project-dir", dir, "--write"], { encoding: "utf8", env: { ...process.env, HYPERVIBE_STACK_HOME: home, HYPERVIBE_STACK_HOST: "" } });
    let out = null;
    try {
      out = JSON.parse(r.stdout.trim().split("\n").pop());
    } catch {
      out = null;
    }
    const first = existsSync(join(dir, "src", "lib", "client-ip.ts")) ? readFileSync(join(dir, "src", "lib", "client-ip.ts"), "utf8").split("\n")[0] : "";
    check(`a project hosted at ${p} receives its host's declaration in src/lib/client-ip.ts, read without any key`, r.status === 0 && out?.declared === true && out.written === "created" && first.trim() === `// hypervibe:client-ip ${declared[p].header} ${declared[p].take}`, `${r.status} ${r.stdout} ${r.stderr}`.slice(0, 400));
  }

  // ─── 2. The project's file, run ─────────────────────────────────────────────
  console.log("\n── The project's file, run as the project runs it ──");
  let n = 0;
  const fileFor = async (decl) => {
    n += 1;
    const file = join(WORK, `client-ip-${n}.ts`);
    writeFileSync(file, C.clientIpSource(decl));
    return import(pathToFileURL(file).href);
  };
  const H = (value, name = "x-forwarded-for") => new Headers(value === null ? {} : { [name]: value });
  const last = await fileFor({ header: "x-forwarded-for", take: "last", host: "Hôte qui ajoute", declared: true });
  const first = await fileFor({ header: "x-forwarded-for", take: "first", host: "Hôte qui écrase", declared: true });
  const real = await fileFor({ header: "x-real-ip", take: "first", host: null, declared: true });
  check("the source carries no placeholder and names its declaration on its first line", !/\{\{/.test(C.clientIpSource(declared.scaleway)) && C.clientIpSource(declared.scaleway).startsWith("// hypervibe:client-ip x-forwarded-for last\n"));
  // The attack of the review: a visitor who writes the header's first value.
  const forged = new Set();
  for (let i = 0; i < 50; i += 1) forged.add(last.clientIp(H(`198.51.100.${i}, 203.0.113.9`)));
  check("where the host adds its value last: fifty forged first values are ONE visitor (the host's own value)", forged.size === 1 && [...forged][0] === "203.0.113.9", [...forged].slice(0, 3).join(" "));
  const naive = new Set();
  for (let i = 0; i < 50; i += 1) naive.add(first.clientIp(H(`198.51.100.${i}, 203.0.113.9`)));
  check("... witness: read by its first value, the same requests are fifty visitors (the old reading)", naive.size === 50);
  check("where the host overwrites the header, its only value is the visitor", first.clientIp(H("203.0.113.7")) === "203.0.113.7" && last.clientIp(H("203.0.113.7")) === "203.0.113.7");
  check("another header is read when the host declares it, and x-forwarded-for is then not", real.clientIp(H("203.0.113.5", "x-real-ip")) === "203.0.113.5" && real.clientIp(H("203.0.113.5")) === null);
  check("no header, an empty one, null headers: no address (null), never the word \"unknown\"", [last.clientIp(H(null)), last.clientIp(H("")), last.clientIp(null), last.clientIp(undefined), last.clientIp(H(" , "))].every((x) => x === null));
  check("a private or local address is a proxy's, never a visitor's: no address", ["10.0.0.4", "192.168.1.9", "172.16.3.3", "172.31.255.1", "127.0.0.1", "169.254.1.1", "100.64.0.9", "::1", "fd12:3456::1", "fe80::1", "::ffff:10.0.0.1"].every((ip) => last.clientIp(H(`203.0.113.1, ${ip}`)) === null) && last.clientIp(H("172.32.0.1")) === "172.32.0.1" && last.clientIp(H("100.128.0.1")) === "100.128.0.1");
  check("something that is no address is not one", [last.clientIp(H("javascript:alert(1)")), last.clientIp(H("a".repeat(200))), last.clientIp(H("203.0.113.1; drop"))].every((x) => x === null));
  check("an IPv6 visitor is counted as its /64, however the address is written; an IPv4 one mapped in IPv6 as itself", last.clientIp(H("2001:db8:1:2:aaaa:bbbb:cccc:dddd")) === "2001:db8:1:2::/64" && last.clientIp(H("2001:0DB8:0001:0002::1")) === "2001:db8:1:2::/64" && last.clientIp(H("2001:db8:1:3::1")) === "2001:db8:1:3::/64" && last.clientIp(H("2001:db8::1")) === "2001:db8:0:0::/64" && last.clientIp(H("::ffff:203.0.113.4")) === "203.0.113.4");

  // The counts, with the limiter the harness writes into a project.
  const limiterFile = join(WORK, "rate-limit.ts");
  writeFileSync(limiterFile, readFileSync(join(ROOT, "templates", "2fa", "rate-limit.ts"), "utf8"));
  const { checkRateLimit } = await import(pathToFileURL(limiterFile).href);
  check("the key of a count per address is the scope and the address", last.addressKey(H("198.51.100.1, 203.0.113.9"), "contact:") === "contact:203.0.113.9" && last.addressKey(H("203.0.113.9")) === "203.0.113.9");
  const noAddress = new Set();
  for (let i = 0; i < 400; i += 1) noAddress.add(last.addressKey(H(null), "signup:"));
  check("without an address, requests are spread over twenty counts: no single count of five closes the door on everyone", noAddress.size === 20 && [...noAddress].every((k) => /^signup:no-address:(?:\d|1\d)$/.test(k)), String(noAddress.size));
  let passed = 0;
  for (let i = 0; i < 400; i += 1) if (checkRateLimit(last.addressKey(H(null), "essai:")).allowed) passed += 1;
  check("... and a flood without an address still meets a ceiling (a hundred in fifteen minutes, where the old \"unknown\" stopped everyone at five)", passed === 100, String(passed));
  // One account, attacked from one address, then from many.
  const attacker = H("203.0.113.66");
  let tried = 0;
  for (let i = 0; i < 50; i += 1) if (checkRateLimit(last.accountKey(attacker, "login:account:", "Ada@Exemple.fr")).allowed) tried += 1;
  const owner = ["198.51.100.1", "198.51.100.2", "198.51.100.3", "198.51.100.4", "198.51.100.5", "198.51.100.6", "198.51.100.7", "198.51.100.8"].map((ip) => last.accountKey(H(ip), "login:account:", "ada@exemple.fr"));
  const attackerKey = last.accountKey(attacker, "login:account:", "ada@exemple.fr");
  check("an account's count is its own, whatever the case of its name, and one address fills only its share of it", tried === 5 && new Set(owner).size > 1 && owner.some((k) => k !== attackerKey) && attackerKey === last.accountKey(attacker, "login:account:", " ADA@exemple.fr "), `${tried} ${[...new Set(owner)].join(" ")}`);
  const stillIn = owner.find((k) => k !== attackerKey);
  check("... so whoever fills it from their own address does not close the account for its owner on another one", checkRateLimit(stillIn).allowed === true);
  let fromMany = 0;
  for (let i = 0; i < 2000; i += 1) if (checkRateLimit(last.accountKey(H(`192.0.2.${i % 250}, 203.0.${Math.floor(i / 250)}.${i % 250}`), "login:account:", "cible@exemple.fr")).allowed) fromMany += 1;
  check("... and from two thousand addresses at once, an account's password gets twenty tries in fifteen minutes, not ten thousand", fromMany === 20, String(fromMany));
  const slots = new Set();
  for (let i = 0; i < 200; i += 1) slots.add(last.accountKey(H(`203.0.113.${i}`), "", "x").split(":").pop());
  check("the shares of an account's count are four, and no address falls outside them", slots.size === 4 && [...slots].every((s) => /^[0-3]$/.test(s)) && /^x:[0-3]$/.test(last.accountKey(H(null), "", "x")));

  // ─── 3. Written once, rewritten for another host, never over a hand's edit ──
  console.log("\n── Written once, rewritten for another host, never over an edit ──");
  const web = join(WORK, "web");
  mkdirSync(web, { recursive: true });
  check("absent: created", C.clientIpState(web, { clientAddress: declared.vercel }).state === "absent" && C.ensureClientIp(web, { clientAddress: declared.vercel }) === "created");
  check("the same declaration again: present, nothing rewritten", C.ensureClientIp(web, { clientAddress: declared.vercel }) === "present");
  const file = join(web, "src", "lib", "client-ip.ts");
  const before = statSync(file).mtimeMs;
  check("the project changes host: the file, still as the harness wrote it, takes the new host's declaration", C.clientIpState(web, { clientAddress: declared.scaleway }).state === "stale" && C.ensureClientIp(web, { clientAddress: declared.scaleway }) === "updated" && readFileSync(file, "utf8").startsWith("// hypervibe:client-ip x-forwarded-for last\n") && statSync(file).mtimeMs >= before);
  writeFileSync(file, readFileSync(file, "utf8").replace("const NO_ADDRESS_COUNTS = 20;", "const NO_ADDRESS_COUNTS = 5;"));
  check("edited by hand: the project's own, kept as it is, and said", C.ensureClientIp(web, { clientAddress: declared.vercel }) === "kept" && readFileSync(file, "utf8").includes("const NO_ADDRESS_COUNTS = 5;"));
  writeFileSync(file, "export const clientIp = () => null;\n");
  check("... a file without the harness's first line too", C.ensureClientIp(web, { clientAddress: declared.vercel }) === "kept");

  // ─── 4. Nothing reads the header by itself any more ─────────────────────────
  console.log("\n── No code written into a project reads the header by itself ──");
  const walk = (dir, out = []) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) {
        if (name !== "tests" && name !== "node_modules") walk(p, out);
      } else if (/\.(?:ts|tsx|mjs)$/.test(name)) out.push(p);
    }
    return out;
  };
  // login-limit.mjs keeps, word for word, the forms that versions up to 3.4.22 wrote: it recognises
  // them, it never writes them. Its lines are data.
  const HISTORY = new Set(["scripts/login-limit.mjs"]);
  const readers = [];
  const unknowns = [];
  for (const p of [...walk(join(ROOT, "templates")), ...walk(join(ROOT, "scripts"))]) {
    const rel = relative(ROOT, p).split("\\").join("/");
    if (HISTORY.has(rel) || rel === "templates/security/client-ip.ts" || rel === "scripts/_client-ip.mjs" || /^scripts\/host\//.test(rel)) continue;
    const text = readFileSync(p, "utf8");
    if (/headers[^\n]{0,40}\.get\(\s*["']x-forwarded-for["']\s*\)/i.test(text)) readers.push(rel);
    if (/\?\?\s*["']unknown["']/.test(text) && /checkRateLimit/.test(text)) unknowns.push(rel);
  }
  check("no template and no script reads x-forwarded-for by itself: the project's file does", readers.length === 0, readers.join(", "));
  check("... and none names a count \"unknown\" for the requests without an address", unknowns.length === 0, unknowns.join(", "));
  const security = readFileSync(join(ROOT, "scripts", "setup-security.mjs"), "utf8");
  const users = readFileSync(join(ROOT, "scripts", "setup-auth-users.mjs"), "utf8");
  for (const [name, text] of [["setup-security.mjs", security], ["setup-auth-users.mjs", users]]) {
    check(`${name}: the rate-limited procedure counts by addressKey(ctx.headers), its import written with it, and the project's file made ready`, /checkRateLimit\(addressKey\(ctx\.headers\)\)/.test(text) && /import \{ addressKey \} from "~\/lib\/client-ip";/.test(text) && /ensureClientIp\(/.test(text));
  }
  for (const name of ["setup-auth-admin.mjs", "setup-2fa.mjs", "setup-email.mjs"]) {
    check(`${name} makes the project's file ready with the code that imports it`, /ensureClientIp\(WEB_DIR, \{ clientAddress: await hostClientAddress\(WEB_DIR\) \}\)/.test(readFileSync(join(ROOT, "scripts", name), "utf8")));
  }
  const twoSteps = readFileSync(join(ROOT, "templates", "2fa", "signin-actions.ts"), "utf8");
  const codeAt = twoSteps.indexOf('checkRateLimit("login:code:admin")');
  check("the 6-digit code has a count of its own, which depends on no address, asked before the code is checked and only once the password was right", codeAt > twoSteps.indexOf("await verifyPassword(password, getAdminPasswordHash())") && codeAt < twoSteps.indexOf("verifyTotp(code)") && codeAt > 0);
  check("... and the account its own, before the password is checked", twoSteps.indexOf('accountKey(requestHeaders, "login:account:", "admin")') > 0 && twoSteps.indexOf('accountKey(requestHeaders, "login:account:", "admin")') < twoSteps.indexOf("await verifyPassword("));

  // The code a skill gives to write follows the same rule: an example is copied as it is.
  const skills = readdirSync(join(ROOT, "skills")).filter((d) => existsSync(join(ROOT, "skills", d, "SKILL.md")));
  const lf = (d) => readFileSync(join(ROOT, "skills", d, "SKILL.md"), "utf8").replace(/\r\n/g, "\n");
  const byHand = skills.filter((d) => [...lf(d).matchAll(/^[ \t]*```\w*\n([\s\S]*?)^[ \t]*```/gm)].some(([, code]) => /\.get\(\s*["']x-(?:forwarded-for|real-ip)["']\s*\)|\?\?\s*["']unknown["']/i.test(code)));
  check("no skill's example reads x-forwarded-for by itself, nor counts under \"unknown\"", byHand.length === 0, byHand.join(", "));

  // The users' two-step sign-in is written from its skill, which has no template: its authorize()
  // is played as it stands.
  const example = /```ts\n( {3}async authorize\(credentials, request\) \{[\s\S]*?\n) {3}```/.exec(lf("_setup-2fa-users"))?.[1];
  check("_setup-2fa-users gives a whole authorize()", Boolean(example));
  if (example) {
    const text = lf("_setup-2fa-users");
    check("... and names the import it needs", text.includes('import { accountKey, clientIp } from "~/lib/client-ip";'));
    const accounts = { "ana@site.fr": { id: "u1", email: "ana@site.fr", name: "Ana", image: null, passwordHash: "h:secret" }, "bob@site.fr": { id: "u2", email: "bob@site.fr", name: "Bob", image: null, passwordHash: "h:secret" } };
    const play = async (credentials, { ip = "203.0.113.7", full = [] } = {}) => {
      const keys = [];
      class TooManyAttempts extends Error {}
      const names = ["clientIp", "accountKey", "checkRateLimit", "TooManyAttempts", "verifyPassword", "verifyLoginProof", "isTwoFactorEnabled", "findAccountByEmail", "db", "users", "eq"];
      const provider = new Function(...names, `return ({ ${example.replace(/ as string \| undefined/g, "")} });`)(
        () => ip,
        (_headers, scope, account) => `${scope}${account}`,
        (key) => (keys.push(key), { allowed: !full.includes(key) }),
        TooManyAttempts,
        async (p, h) => h === `h:${p}`,
        (email, proof) => proof === `signed:${email}`,
        async (id) => id === "u2",
        async (email) => accounts[email],
        { query: { users: { findFirst: async ({ where }) => accounts[where] } } },
        { email: "email" },
        (_column, value) => value,
      );
      try {
        // The header a visitor writes: never what the count hangs on.
        return { out: await provider.authorize(credentials, { headers: new Headers({ "x-forwarded-for": `${Math.random()}` }) }), keys };
      } catch (e) {
        return { out: e instanceof TooManyAttempts ? "too many" : String(e), keys };
      }
    };
    const simple = await play({ email: "ana@site.fr", password: "secret" });
    check("... an account without a second factor signs in, counted by its address then by its account", simple.out?.id === "u1" && simple.keys.join() === "login:203.0.113.7,login:account:ana@site.fr", JSON.stringify(simple));
    const local = await play({ email: "ana@site.fr", password: "secret" }, { ip: null });
    check("... without an address, no count shared by everyone: the account's alone", local.out?.id === "u1" && local.keys.join() === "login:account:ana@site.fr", JSON.stringify(local));
    check("... an account's count that is full closes it, whatever address asks", (await play({ email: "ana@site.fr", password: "secret" }, { full: ["login:account:ana@site.fr"] })).out === "too many");
    const proof = await play({ email: "bob@site.fr", proof: "signed:bob@site.fr" });
    check("... a valid proof opens the account with a second factor, and is not counted again", proof.out?.id === "u2" && proof.keys.length === 0, JSON.stringify(proof));
    check("... its password alone, or a forged proof, never does, and counts", (await play({ email: "bob@site.fr", password: "secret" })).out === null && (await play({ email: "bob@site.fr", proof: "x" })).out === null && (await play({ email: "bob@site.fr", proof: "x" })).keys.length >= 1);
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
