// _client-ip.mjs - The visitor's address, read where the project's HOST gives it, written ONCE in a
// generated file (src/lib/client-ip.ts) that every count per address of the project reads: the
// sign-in, the 6-digit code, the public procedures of tRPC, the contact form.
//
// Until 19/11/2026 each of those read `x-forwarded-for` and took its FIRST value. A host that
// overwrites the header with the address it saw makes that the visitor's; a host that adds its
// own value AFTER what the visitor sent leaves the first one to the visitor, who then starts a
// new count at every request by sending another value: no limit on the administrator's password,
// on the 6-digit code, on sign-up. Which header, and which of its values, is the host's to say:
// its module declares it (meta.clientAddress, scripts/host/contract.mjs), and the project's file
// receives it here, when it is set up.
//
//   import { ensureClientIp, hostClientAddress } from "./_client-ip.mjs";
//   ensureClientIp(webDir, { clientAddress: await hostClientAddress(projectDir) });
//
//   node scripts/_client-ip.mjs [--project-dir <dir>] [--web-dir <dir>] [--write]
//     says what the project's host declares and where the project's file stands; --write writes
//     the file when it is absent, or still as the harness wrote it for another declaration.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { render } from "./_render.mjs";

export const CLIENT_IP_FILE = "src/lib/client-ip.ts";
export const CLIENT_IP_IMPORTS = 'from "~/lib/client-ip"';
const MARKER = /^\/\/ hypervibe:client-ip (\S+) (first|last)\r?\n/;

/** What is written when the host's module says nothing (a host this harness does not know, a
 *  folder whose host cannot be told): the LAST value of x-forwarded-for, the one the nearest
 *  proxy added itself. Never the first, which the visitor writes wherever a proxy only appends;
 *  and where that last value is a proxy's own (a private address), the project's file reads it
 *  as "no address", never as one visitor. */
export const CLIENT_ADDRESS_FALLBACK = Object.freeze({ header: "x-forwarded-for", take: "last" });

/** A module's declaration, checked: a header's name in lower case, and `first` or `last`. Anything
 *  else is not a declaration, and the fallback answers. */
export function clientAddressOf(meta) {
  const d = meta?.clientAddress;
  if (d && typeof d.header === "string" && /^[a-z0-9][a-z0-9-]{0,62}$/.test(d.header) && (d.take === "first" || d.take === "last")) {
    return { header: d.header, take: d.take, host: typeof meta.displayName === "string" ? meta.displayName : null, declared: true };
  }
  return { ...CLIENT_ADDRESS_FALLBACK, host: null, declared: false };
}

/** What the project's host declares, from its module (no key is read); the fallback when the host
 *  cannot be told. */
export async function hostClientAddress(projectDir = ".") {
  try {
    const { loadModule } = await import("./stack/resolve.mjs");
    const { module } = await loadModule("host", { projectDir });
    return clientAddressOf(module?.meta);
  } catch {
    return clientAddressOf(null);
  }
}

/** The source of src/lib/client-ip.ts for a declaration. */
export function clientIpSource(clientAddress = null) {
  const d = clientAddress ?? clientAddressOf(null);
  // No brace, no quote, no line break can come from a module's name into the file's comment.
  const host = String(d.host ?? "").replace(/[^\p{L}\p{N} .()-]/gu, "").slice(0, 60);
  return render("security/client-ip.ts", {
    CLIENT_IP_HEADER: d.header,
    CLIENT_IP_TAKE: d.take,
    CLIENT_IP_HOST: host ? `${host}${d.declared ? "" : ", by default"}` : "no host declared one: the harness's default",
  });
}

const lf = (t) => String(t).replace(/\r\n/g, "\n");

/** Where the project's file stands: "absent", "current" (what this declaration writes), "stale"
 *  (as the harness wrote it, for another declaration or by an earlier version of its template) or
 *  "edited" (changed by hand: the project's own, never rewritten). */
export function clientIpState(webDir = ".", { clientAddress = null } = {}) {
  const file = join(webDir, CLIENT_IP_FILE);
  if (!existsSync(file)) return { state: "absent", file };
  const text = readFileSync(file, "utf8");
  const wanted = clientAddress ?? clientAddressOf(null);
  if (lf(text) === lf(clientIpSource(wanted))) return { state: "current", file };
  const m = MARKER.exec(text);
  if (!m) return { state: "edited", file };
  // Still as the harness wrote it for the declaration its first line names (the line of the
  // comment that names the host aside): the harness's own, rewritten for today's declaration.
  const body = (t) => lf(t).split("\n").filter((l) => !/^\/\/ declares \(/.test(l)).join("\n");
  const asWritten = clientIpSource({ header: m[1], take: m[2], host: null, declared: true });
  return { state: body(text) === body(asWritten) ? "stale" : "edited", file, was: { header: m[1], take: m[2] } };
}

/** Writes src/lib/client-ip.ts under `webDir` when it is absent, or still as the harness wrote it
 *  for another declaration: "created", "updated", "present" (current) or "kept" (edited by hand). */
export function ensureClientIp(webDir = ".", { clientAddress = null } = {}) {
  const { state, file } = clientIpState(webDir, { clientAddress });
  if (state === "current") return "present";
  if (state === "edited") return "kept";
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, clientIpSource(clientAddress));
  return state === "absent" ? "created" : "updated";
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
  const args = process.argv.slice(2);
  const valueOf = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  const projectDir = resolve(valueOf("--project-dir") ?? process.cwd());
  const webDir = resolve(valueOf("--web-dir") ?? projectDir);
  const clientAddress = await hostClientAddress(projectDir);
  const before = clientIpState(webDir, { clientAddress });
  const written = args.includes("--write") ? ensureClientIp(webDir, { clientAddress }) : null;
  console.log(JSON.stringify({ ok: true, header: clientAddress.header, take: clientAddress.take, host: clientAddress.host, declared: clientAddress.declared, file: CLIENT_IP_FILE, state: before.state, ...(written ? { written } : {}) }));
}
