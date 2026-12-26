// fake-cloudflare-dns.mjs - The DNS and Email Routing part of the Cloudflare REST API, on the
// loopback, for the dns recettes: what scripts/dns/providers/cloudflare/ reads and writes, through
// HYPERVIBE_CLOUDFLARE_API. It keeps what the real API keeps and answers the way it answers where
// it matters: every answer has `success`, lists come in pages, a token that is not the recette's is
// refused (code 10000), an identical record is refused with 81058, enabling Email Routing adds its
// own MX and needs its right, the catch-all has its own entry. Routing rules and destination
// addresses come 50 at most, a larger size cut down in silence, with a total and no number of
// pages; reading the routing's settings or the bot settings needs their right (refused otherwise,
// state.settingsRefused, state.botManagementRefused): as a real account answered on 14/10/2026.
// state.catchAllRefused refuses the read of a zone's catch-all (a key without the routing's rights).
//
//   const cf = await startFakeCloudflareDns({ token, accounts, zones });
//   cf.url             -> HYPERVIBE_CLOUDFLARE_API
//   cf.state           -> {accounts, zones: Map<id, zone>, destinations: Map<email, verified>, calls}
//   cf.zone(name)      -> the stored zone
//   await cf.close()

import { createServer } from "node:http";

export async function startFakeCloudflareDns({ token = "jeton-cloudflare-de-recette", accounts = [{ id: "acc-1", name: "Compte de recette" }], zones = [], pageSize = 100, routingPageSize = 50, canEnableRouting = true } = {}) {
  let n = 0;
  const nextId = (p) => `${p}${(n += 1)}`;
  const state = {
    accounts,
    zones: new Map(),
    destinations: new Map(),
    calls: [],
    refuse: {},
    canEnableRouting,
  };
  const addZone = (z) => {
    const id = z.id ?? nextId("z");
    state.zones.set(id, {
      id,
      name: z.name,
      status: z.status ?? "active",
      name_servers: z.name_servers ?? ["ana.ns.cloudflare.com", "bob.ns.cloudflare.com"],
      account: { id: z.account ?? accounts[0]?.id },
      records: (z.records ?? []).map((r) => ({ id: nextId("r"), ttl: 1, ...r })),
      routing: { enabled: z.routingEnabled === true, status: z.routingEnabled ? "ready" : "unconfigured", rules: [], catchAll: { enabled: false, matchers: [{ type: "all" }], actions: [{ type: "drop" }] } },
      botManagement: { ai_bots_protection: "disabled", ai_search: "disabled", ai_user: "disabled", ai_training: "disabled", crawler_protection: "disabled", bot_preference_sync_enabled: false, is_robots_txt_managed: false, ...(z.botManagement ?? {}) },
    });
    return id;
  };
  for (const z of zones) addZone(z);

  const page = (list, url, { max = pageSize, totals = true } = {}) => {
    // A page is never longer than the provider's own size, whatever the caller asks.
    const per = Math.min(Number(url.searchParams.get("per_page") ?? max) || max, max);
    const at = Number(url.searchParams.get("page") ?? 1) || 1;
    const slice = list.slice((at - 1) * per, at * per);
    const info = { page: at, per_page: per, count: slice.length, total_count: list.length };
    return { list: slice, info: totals ? { ...info, total_pages: Math.max(1, Math.ceil(list.length / per)) } : info };
  };
  // Routing rules and destination addresses: 50 at most, a total, no number of pages.
  const routingPage = (list, url) => page(list, url, { max: routingPageSize, totals: false });

  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      const path = url.pathname.replace(/^\/client\/v4/, "");
      state.calls.push(`${req.method} ${path}${url.search}`);
      // state.dropAccounts: the connection of that many reads of /accounts is cut, unanswered.
      if (state.dropAccounts && path === "/accounts" && req.method === "GET") {
        state.dropAccounts -= 1;
        req.socket.destroy();
        return;
      }
      const send = (status, body) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      const ok = (result, extra = {}) => send(200, { success: true, errors: [], messages: [], result, ...extra });
      const fail = (status, code, message) => send(status, { success: false, errors: [{ code, message }], messages: [], result: null });
      if (req.headers.authorization !== `Bearer ${token}`) return fail(403, 10000, "Authentication error");
      const refused = state.refuse[`${req.method} ${path}`];
      if (refused) return fail(refused.status ?? 400, refused.code ?? 9000, refused.message);
      const body = raw ? JSON.parse(raw) : null;

      if (path === "/accounts" && req.method === "GET") {
        const p = page(state.accounts, url);
        return ok(p.list, { result_info: p.info });
      }
      const am = /^\/accounts\/([^/]+)\/email\/routing\/addresses$/.exec(path);
      if (am && req.method === "GET") {
        const list = [...state.destinations].map(([email, verified]) => ({ email, verified: verified ? "2026-10-14T00:00:00Z" : null }));
        const p = routingPage(list, url);
        return ok(p.list, { result_info: p.info });
      }
      if (am && req.method === "POST") {
        if (!state.destinations.has(body.email)) state.destinations.set(body.email, false);
        return ok({ email: body.email, verified: null });
      }
      if (path === "/zones" && req.method === "GET") {
        const name = url.searchParams.get("name");
        const acc = url.searchParams.get("account.id");
        const list = [...state.zones.values()].filter((z) => (!name || z.name === name) && (!acc || z.account.id === acc)).map(({ records, routing, botManagement, ...z }) => z);
        const p = page(list, url);
        return ok(p.list, { result_info: p.info });
      }
      if (path === "/zones" && req.method === "POST") {
        if ([...state.zones.values()].some((z) => z.name === body.name)) return fail(400, 1061, "already exists");
        const id = addZone({ name: body.name, status: "pending", account: body.account?.id });
        const { records, routing, botManagement, ...z } = state.zones.get(id);
        return ok(z);
      }
      const zm = /^\/zones\/([^/]+)(\/.*)?$/.exec(path);
      if (!zm) return fail(404, 7003, "Could not route");
      const zone = state.zones.get(zm[1]);
      if (!zone) return fail(404, 1001, "Invalid zone identifier");
      const rest = zm[2] ?? "";
      if (rest === "" && req.method === "GET") {
        const { records, routing, botManagement, ...z } = zone;
        return ok(z);
      }
      if (rest === "" && req.method === "DELETE") {
        state.zones.delete(zone.id);
        return ok({ id: zone.id });
      }
      if (rest === "/dns_records" && req.method === "GET") {
        const type = url.searchParams.get("type");
        const name = url.searchParams.get("name");
        const list = zone.records.filter((r) => (!type || r.type === type) && (!name || r.name === name));
        const p = page(list, url);
        return ok(p.list, { result_info: p.info });
      }
      if (rest === "/dns_records" && req.method === "POST") {
        if (state.refuseNames?.[body.name]) return fail(400, 9000, state.refuseNames[body.name]);
        if (state.claimExisting?.includes(body.name)) return fail(400, state.claimCode ?? 81058, "An identical record already exists.");
        if (zone.records.some((r) => r.type === body.type && r.name === body.name && r.content === body.content)) return fail(400, 81058, "An identical record already exists.");
        // A CNAME shares its name with nothing, except at the zone's apex, where Cloudflare flattens
        // it: there it conflicts only with the apex's addresses, and the mail stays beside it
        // (Cloudflare's documentation, "CNAME flattening" and "Records with the same name").
        const apexCname = body.type === "CNAME" && body.name === zone.name;
        if (body.type === "CNAME" && zone.records.some((r) => r.name === body.name && (!apexCname || ["A", "AAAA", "CNAME"].includes(r.type)))) return fail(400, 81053, "An A, AAAA, or CNAME record with that host already exists.");
        const r = { id: nextId("r"), ...body };
        zone.records.push(r);
        return ok(r);
      }
      const rm = /^\/dns_records\/([^/]+)$/.exec(rest);
      if (rm && req.method === "GET") {
        const r = zone.records.find((x) => x.id === rm[1]);
        return r ? ok(r) : fail(404, 81044, "Record does not exist.");
      }
      if (rm && req.method === "DELETE") {
        // A recette's provider that answers a deletion it did not do.
        if (state.keepDeleted) return ok({ id: rm[1] });
        const before = zone.records.length;
        zone.records = zone.records.filter((x) => x.id !== rm[1]);
        return zone.records.length < before ? ok({ id: rm[1] }) : fail(404, 81044, "Record does not exist.");
      }
      if (rest === "/email/routing" && req.method === "GET") {
        // Reading the routing's settings needs "Zone Settings": a token without it is refused.
        if (state.settingsRefused) return fail(403, 10000, "Authentication error");
        return ok({ enabled: zone.routing.enabled, status: zone.routing.status, name: zone.name });
      }
      if (rest === "/bot_management" && req.method === "GET") {
        // A number: refused that many times, then read (a refusal that passes).
        if (state.botManagementRefused) {
          if (typeof state.botManagementRefused === "number") state.botManagementRefused -= 1;
          return fail(403, 10000, "Authentication error");
        }
        return ok(zone.botManagement);
      }
      if (rest === "/email/routing/dns" && req.method === "POST") {
        if (!state.canEnableRouting) return fail(403, 10000, "Authentication error");
        // A recette's provider that answers, but whose settings stay off.
        if (state.stayOff) return ok({ enabled: true });
        zone.routing.enabled = true;
        zone.routing.status = "ready";
        for (const [i, host] of ["route1.mx.cloudflare.net", "route2.mx.cloudflare.net", "route3.mx.cloudflare.net"].entries()) {
          if (!zone.records.some((r) => r.type === "MX" && r.content === host)) zone.records.push({ id: nextId("r"), type: "MX", name: zone.name, content: host, priority: 10 + i * 30 });
        }
        return ok({ enabled: true });
      }
      if (rest === "/email/routing/rules" && req.method === "GET") {
        const p = routingPage(zone.routing.rules, url);
        return ok(p.list, { result_info: p.info });
      }
      if (rest === "/email/routing/rules" && req.method === "POST") {
        const rule = { id: nextId("rule"), ...body };
        zone.routing.rules.push(rule);
        return ok(rule);
      }
      if (rest === "/email/routing/rules/catch_all" && req.method === "GET") return state.catchAllRefused ? fail(403, 10000, "Authentication error") : ok(zone.routing.catchAll);
      if (rest === "/email/routing/rules/catch_all" && req.method === "PUT") {
        // A recette's provider that answers a catch-all it does not keep.
        if (state.catchAllStuck) return ok({ ...body });
        zone.routing.catchAll = { ...body };
        return ok(zone.routing.catchAll);
      }
      const rr = /^\/email\/routing\/rules\/([^/]+)$/.exec(rest);
      if (rr && req.method === "DELETE") {
        const before = zone.routing.rules.length;
        zone.routing.rules = zone.routing.rules.filter((r) => r.id !== rr[1]);
        return zone.routing.rules.length < before ? ok({ id: rr[1] }) : fail(404, 1000, "not found");
      }
      return fail(404, 7003, "Could not route");
    });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    token,
    state,
    zone: (name) => [...state.zones.values()].find((z) => z.name === name),
    close: () => new Promise((ok) => server.close(ok)),
  };
}
