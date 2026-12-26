// http.mjs - The one way the Forgejo module (index.mjs), its only caller, reaches an instance: its
// REST API v1, over HTTPS, with Node's own fetch. Forgejo has no official command line: nothing is
// run, nothing is installed. The key goes in the `Authorization: token <key>` header only, never in
// the address nor in an argument; a value travels only in the request's body (rules 2 and 3 of
// scripts/forge/contract.mjs). The address is the instance's, given by the module, never written
// here.
//
// A request that gets no answer ends after CALL_MS (30 s): an instance that stops answering must
// never leave a command waiting for ever, with nothing said (review of 19/11/2026).
//
// Recettes only: HYPERVIBE_FORGEJO_STANDIN, a stand-in for an instance (a .mjs whose `answer`
// takes the request the module would send and gives back what the instance would answer,
// tests/fixtures/fake-forgejo.mjs), no network then; HYPERVIBE_FORGE_CALL_MS, how long a
// request may stay without an answer.

import { pathToFileURL } from "node:url";

const STANDIN = () => ((process.env.HYPERVIBE_FORGEJO_STANDIN ?? "").endsWith(".mjs") ? process.env.HYPERVIBE_FORGEJO_STANDIN : null);
let standIn = null;
const CALL_MS = () => (Number(process.env.HYPERVIBE_FORGE_CALL_MS) > 0 ? Number(process.env.HYPERVIBE_FORGE_CALL_MS) : 30000);

/** One request to an instance. `url`: the full address (the instance's API and the route, with its
 *  query); `token`: the key, put in its header, or null (a route Forgejo answers without one);
 *  `body`: sent as JSON with its type. @returns {Promise<{status: number, bytes: Buffer, text:
 *  string, error?: string}>} status 0 when no answer came (the network, a refused certificate). */
export async function request({ method = "GET", url, token = null, body = undefined }) {
  const headers = { Accept: "application/json, text/plain" };
  if (token) headers.Authorization = `token ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const payload = body !== undefined ? JSON.stringify(body) : undefined;
  const path = STANDIN();
  if (path) {
    standIn ??= await import(pathToFileURL(path).href);
    const r = await standIn.answer({ method, url, headers, body: payload });
    const bytes = Buffer.isBuffer(r.body) ? r.body : Buffer.from(String(r.body ?? ""), "utf8");
    return { status: r.status, bytes, text: bytes.toString("utf8") };
  }
  try {
    // One limit for the whole exchange, the answer's body included (an artifact's archive).
    const r = await fetch(url, { method, headers, body: payload, redirect: "error", signal: AbortSignal.timeout(CALL_MS()) });
    const bytes = Buffer.from(await r.arrayBuffer());
    return { status: r.status, bytes, text: bytes.toString("utf8") };
  } catch (e) {
    if (e?.name === "TimeoutError") return { status: 0, bytes: Buffer.alloc(0), text: "", error: `no answer in ${CALL_MS() / 1000} s` };
    return { status: 0, bytes: Buffer.alloc(0), text: "", error: String(e?.cause?.message ?? e?.message ?? e).slice(0, 300) };
  }
}
