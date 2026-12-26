// s3-via-host.mjs - A request sent to the local S3 server (fake-s3.mjs) under the provider's OWN
// host, for the recettes of what addresses a bucket by its host (the provider's presets do).
//
// A local server has no DNS for "<bucket>.s3.<region>.<provider>": the request goes to the
// loopback, with the Host it was signed for. The server then recomputes the signature from what
// the client really signed (start it with `virtualHost`). Node's fetch cannot set a Host, hence
// this small sender.
//
//   const send = viaHost(s3.port);
//   const res = await send("https://bucket.s3.fr-par.scw.cloud/key?x=1", { method, headers, body });

import { request } from "node:http";

/** @returns {(url: string, init?: {method?: string, headers?: object, body?: Uint8Array|string}) => Promise<Response>} */
export function viaHost(port) {
  return (url, init = {}) =>
    new Promise((resolve, reject) => {
      const u = new URL(String(url));
      const method = init.method ?? "GET";
      const req = request({ host: "127.0.0.1", port, method, path: `${u.pathname}${u.search}`, headers: { ...init.headers, host: u.host } }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const headers = Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : String(v)]));
          const empty = method === "HEAD" || res.statusCode === 204 || res.statusCode === 304;
          resolve(new Response(empty ? null : Buffer.concat(chunks), { status: res.statusCode, headers }));
        });
      });
      req.on("error", reject);
      if (init.body) req.write(Buffer.from(init.body));
      req.end();
    });
}
