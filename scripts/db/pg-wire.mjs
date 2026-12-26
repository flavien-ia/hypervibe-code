// pg-wire.mjs - A PostgreSQL client with no dependency: the harness's own way into any database
// that speaks the PostgreSQL protocol, for the modules whose provider answers no SQL over HTTP.
//
// What it does, and only that: open ONE connection (TLS, carrying the server's name for the
// providers that route on it), authenticate (SCRAM-SHA-256, MD5, or a password that only a TLS
// channel may carry), run a statement with or without parameters, run several inside one
// transaction, and close. Values come back as TEXT, as the server sends them, in rows keyed by
// column name: the shape of the harness's other executor, so that everything above it (the SQL
// command, the drift check, the export) reads both the same way.
//
// A connection URL is a secret, whole (scripts/db/contract.mjs, rule 2): nothing here prints it,
// no error carries it, and its password only ever goes to the server, inside the protocol
// (SCRAM does not send it at all).
//
// TLS, as libpq names it (the `sslmode` of the URL):
//   disable            never
//   allow, prefer      when the server offers it, without checking its certificate
//   require            always, and the certificate IS checked against the machine's authorities,
//                      with the server's name (what node-postgres does too): a password must
//                      not reach whoever answers at that name
//   verify-ca/-full    always, checked
//   no-verify          always, NOT checked: said by the person, for a server with its own authority
// No `sslmode`: `prefer` for this machine (a local server rarely has a certificate), `require`
// for any other host. disable, allow and prefer are refused for any host but this machine.
//
// Written from the protocol's documentation (postgresql.org/docs/current/protocol.html, v3.0)
// and from RFC 5802 / RFC 7677 for SCRAM, whose published example the recette replays.

import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto";
import net from "node:net";
import tls from "node:tls";

const PROTOCOL_3 = 196608;
const SSL_REQUEST = 80877103;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1"]);

/** Whether the password itself may be sent: on an encrypted channel, or to this very machine. */
export const passwordMayTravel = ({ encrypted, host }) => encrypted === true || LOOPBACK.has(host);

/** A failure of the database or of the wire, never carrying the connection. */
export class PgError extends Error {
  constructor(message, { sqlstate = null, detail = null, hint = null, position = null, wire = false } = {}) {
    super(message);
    this.name = "PgError";
    this.sqlstate = sqlstate;
    this.detail = detail;
    this.hint = hint;
    this.position = position;
    this.wire = wire;
  }
}

// ── the connection URL ──────────────────────────────────────────────────────
/** @returns {{user: string, password: string, host: string, port: number, database: string, sslmode: string}} */
export function parseConnection(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new PgError("Invalid connection string (not a URL).");
  }
  if (!/^postgres(ql)?:$/.test(u.protocol)) throw new PgError("Invalid connection string: it does not start with postgres:// or postgresql://.");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (!host) throw new PgError("Invalid connection string: no host.");
  const decode = (s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  const user = decode(u.username);
  if (!user) throw new PgError("Invalid connection string: no user.");
  const database = decode(u.pathname.replace(/^\//, "")) || user;
  const asked = (u.searchParams.get("sslmode") || "").toLowerCase();
  const known = ["disable", "allow", "prefer", "require", "verify-ca", "verify-full", "no-verify"];
  if (asked && !known.includes(asked)) throw new PgError(`Invalid connection string: unknown sslmode "${asked}".`);
  const sslmode = asked || (LOOPBACK.has(host) ? "prefer" : "require");
  // Off this machine, the password never travels in clear: a mode that may skip TLS is refused
  // (3.5.0 beta). `no-verify` stays, said by the person for a server with
  // its own authority: the channel is encrypted, its certificate not checked.
  if (!LOOPBACK.has(host) && ["disable", "allow", "prefer"].includes(sslmode)) {
    throw new PgError(`Refused: sslmode=${sslmode} could send the password unencrypted to ${host}. Off this machine, use sslmode=require (or verify-full, or no-verify for a server whose certificate comes from its own authority).`);
  }
  return { user, password: decode(u.password), host, port: Number(u.port || 5432), database, sslmode };
}

// ── messages ────────────────────────────────────────────────────────────────
const int32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeInt32BE(n);
  return b;
};
const int16 = (n) => {
  const b = Buffer.alloc(2);
  b.writeInt16BE(n);
  return b;
};
const cstr = (s) => Buffer.from(`${s}\0`, "utf8");
const message = (type, ...parts) => {
  const payload = Buffer.concat(parts);
  return Buffer.concat([Buffer.from(type, "ascii"), int32(payload.length + 4), payload]);
};

function startupMessage(user, database) {
  const payload = Buffer.concat([
    int32(PROTOCOL_3),
    cstr("user"),
    cstr(user),
    cstr("database"),
    cstr(database),
    cstr("client_encoding"),
    cstr("UTF8"),
    cstr("application_name"),
    cstr("hypervibe"),
    Buffer.from([0]),
  ]);
  return Buffer.concat([int32(payload.length + 4), payload]);
}

/** A value as the server reads it in text: NULL, a boolean, a date, JSON, or its string. */
function textOf(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value ? "t" : "f";
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return `\\x${value.toString("hex")}`;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

// ── SCRAM-SHA-256 (RFC 5802, RFC 7677) ──────────────────────────────────────
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();
const sha256 = (data) => createHash("sha256").update(data).digest();
const xor = (a, b) => Buffer.from(a.map((x, i) => x ^ b[i]));

/** The client's side of SCRAM, as a pure function: the recette replays RFC 7677's example on it.
 *  PostgreSQL leaves the name empty in `n=` (the startup message already carried it). */
export function scramFinal({ password, clientFirstBare, serverFirst }) {
  const attrs = Object.fromEntries(serverFirst.split(",").map((p) => [p[0], p.slice(2)]));
  const nonce = attrs.r;
  const clientNonce = /(?:^|,)r=([^,]*)/.exec(clientFirstBare)?.[1] ?? "";
  if (!nonce || !nonce.startsWith(clientNonce) || !attrs.s || !attrs.i) throw new PgError("The server's SCRAM challenge is malformed.");
  const iterations = Number(attrs.i);
  if (!Number.isInteger(iterations) || iterations < 1) throw new PgError("The server's SCRAM challenge is malformed.");
  const salted = pbkdf2Sync(Buffer.from(password.normalize("NFKC"), "utf8"), Buffer.from(attrs.s, "base64"), iterations, 32, "sha256");
  const clientKey = hmac(salted, "Client Key");
  const storedKey = sha256(clientKey);
  const withoutProof = `c=biws,r=${nonce}`;
  const authMessage = `${clientFirstBare},${serverFirst},${withoutProof}`;
  const proof = xor(clientKey, hmac(storedKey, authMessage)).toString("base64");
  const serverSignature = hmac(hmac(salted, "Server Key"), authMessage).toString("base64");
  return { clientFinal: `${withoutProof},p=${proof}`, serverSignature };
}

/** What PostgreSQL keeps for a password (pg_authid.rolpassword), computed here: a role created
 *  with `PASSWORD '<this>'` is stored as given (PostgreSQL recognises the form), so the password
 *  itself never travels in a statement, where a log of the database's statements could keep it.
 *  The recette checks it against RFC 7677's example. */
export function scramVerifier(password, { salt = randomBytes(16), iterations = 4096 } = {}) {
  const salted = pbkdf2Sync(Buffer.from(String(password).normalize("NFKC"), "utf8"), salt, iterations, 32, "sha256");
  const storedKey = sha256(hmac(salted, "Client Key"));
  const serverKey = hmac(salted, "Server Key");
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${storedKey.toString("base64")}:${serverKey.toString("base64")}`;
}

// ── reading the wire ────────────────────────────────────────────────────────
/** Pulls whole messages (or the single byte that answers a TLS request) off a socket. */
function wireReader(socket) {
  let buf = Buffer.alloc(0);
  let waiting = null;
  let ended = null;
  const settle = (fn, value) => {
    const w = waiting;
    waiting = null;
    w[fn](value);
  };
  const pump = () => {
    if (!waiting) return;
    if (waiting.byte) {
      if (buf.length >= 1) {
        const b = buf[0];
        buf = buf.subarray(1);
        return settle("resolve", b);
      }
    } else if (buf.length >= 5) {
      const len = buf.readInt32BE(1);
      if (len < 4) return settle("reject", new PgError("The server sent a malformed message.", { wire: true }));
      if (buf.length >= 1 + len) {
        const type = String.fromCharCode(buf[0]);
        const body = buf.subarray(5, 1 + len);
        buf = buf.subarray(1 + len);
        return settle("resolve", { type, body });
      }
    }
    if (ended) settle("reject", ended);
  };
  const onData = (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    pump();
  };
  const onError = (e) => {
    ended ??= new PgError(`The connection to the database failed (${e?.code ?? e?.message ?? "network"}).`, { wire: true });
    pump();
  };
  const onClose = () => {
    ended ??= new PgError("The database closed the connection.", { wire: true });
    pump();
  };
  socket.on("data", onData);
  socket.on("error", onError);
  socket.on("close", onClose);
  return {
    byte: () => new Promise((resolve, reject) => {
      waiting = { resolve, reject, byte: true };
      pump();
    }),
    next: () => new Promise((resolve, reject) => {
      waiting = { resolve, reject, byte: false };
      pump();
    }),
    detach() {
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
      return buf.length;
    },
  };
}

/** An ErrorResponse, as the server wrote it, into an error that carries no connection. */
function serverError(body) {
  const f = {};
  let i = 0;
  while (i < body.length && body[i] !== 0) {
    const code = String.fromCharCode(body[i]);
    const end = body.indexOf(0, i + 1);
    f[code] = body.subarray(i + 1, end).toString("utf8");
    i = end + 1;
  }
  return new PgError(`${f.V ?? f.S ?? "ERROR"}: ${f.M ?? "the database refused"}${f.C ? ` (${f.C})` : ""}`, {
    sqlstate: f.C ?? null,
    detail: f.D ?? null,
    hint: f.H ?? null,
    position: f.P ? Number(f.P) : null,
  });
}

const cstrings = (body, from = 0) => {
  const out = [];
  let i = from;
  while (i < body.length && body[i] !== 0) {
    const end = body.indexOf(0, i);
    out.push(body.subarray(i, end).toString("utf8"));
    i = end + 1;
  }
  return out;
};

function rowDescription(body) {
  const n = body.readInt16BE(0);
  const names = [];
  let i = 2;
  for (let k = 0; k < n; k += 1) {
    const end = body.indexOf(0, i);
    names.push(body.subarray(i, end).toString("utf8"));
    i = end + 1 + 18; // table oid, column, type oid, size, modifier, format
  }
  return names;
}

function dataRow(body, names) {
  const n = body.readInt16BE(0);
  const row = {};
  let i = 2;
  for (let k = 0; k < n; k += 1) {
    const len = body.readInt32BE(i);
    i += 4;
    row[names[k] ?? `column${k + 1}`] = len < 0 ? null : body.subarray(i, i + len).toString("utf8");
    if (len > 0) i += len;
  }
  return row;
}

/** "INSERT 0 3" -> 3, "SELECT 2" -> 2, "CREATE TABLE" -> null. */
function tagOf(body) {
  const tag = body.subarray(0, Math.max(0, body.indexOf(0))).toString("utf8");
  const parts = tag.split(" ");
  const counted = ["INSERT", "SELECT", "UPDATE", "DELETE", "MERGE", "MOVE", "FETCH", "COPY"].includes(parts[0]);
  return { command: parts[0] || null, rowCount: counted ? Number(parts.at(-1)) : null };
}

const withTimeout = (promise, ms, what, onExpire) => {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        onExpire?.();
        reject(new PgError(`The database did not answer in time (${what}, ${Math.round(ms / 1000)} s).`, { wire: true }));
      }, ms);
    }),
  ]);
};

// ── one connection ──────────────────────────────────────────────────────────
/**
 * @param {string} url
 * @param {{connectTimeoutMs?: number, queryTimeoutMs?: number, ca?: string|string[]}} [opts]
 *   ca: an authority to trust in addition to the machine's (a provider that signs with its own)
 */
export async function connect(url, { connectTimeoutMs = 30000, queryTimeoutMs = 120000, ca } = {}) {
  const target = parseConnection(url);
  const { user, password, host, port, database, sslmode } = target;
  let socket = net.connect({ host, port });
  const destroy = () => socket.destroy();

  const opened = new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", (e) => reject(new PgError(`The database could not be reached at ${host}:${port} (${e?.code ?? e?.message ?? "network"}).`, { wire: true })));
  });
  await withTimeout(opened, connectTimeoutMs, "connection", destroy);
  socket.setNoDelay(true);

  let reader = wireReader(socket);
  let encrypted = false;
  if (sslmode !== "disable") {
    socket.write(Buffer.concat([int32(8), int32(SSL_REQUEST)]));
    const answer = await withTimeout(reader.byte(), connectTimeoutMs, "TLS request", destroy);
    if (answer === 0x53) {
      // 'S': the server speaks TLS from here. The reader moves to the encrypted socket.
      if (reader.detach() > 0) {
        destroy();
        throw new PgError("The server sent data before the TLS handshake: refused (a man in the middle could be injecting it).", { wire: true });
      }
      const verify = !["allow", "prefer", "no-verify"].includes(sslmode);
      const secure = tls.connect({
        socket,
        servername: net.isIP(host) ? undefined : host,
        rejectUnauthorized: verify,
        ...(ca ? { ca: [...tls.rootCertificates, ...[].concat(ca)] } : {}),
      });
      const shaken = new Promise((resolve, reject) => {
        secure.once("secureConnect", resolve);
        secure.once("error", (e) => reject(new PgError(`The TLS handshake with ${host} failed (${e?.code ?? e?.message}).${verify ? " The server's certificate was checked against this machine's authorities." : ""}`, { wire: true })));
      });
      await withTimeout(shaken, connectTimeoutMs, "TLS handshake", () => secure.destroy());
      socket = secure;
      reader = wireReader(socket);
      encrypted = true;
    } else if (answer === 0x4e) {
      // 'N': no TLS at this server.
      if (["require", "verify-ca", "verify-full", "no-verify"].includes(sslmode)) {
        destroy();
        throw new PgError(`The server at ${host} refuses TLS, and the connection asks for it (sslmode=${sslmode}): nothing was sent.`, { wire: true });
      }
    } else {
      destroy();
      throw new PgError("The server answered the TLS request with something else than yes or no: refused.", { wire: true });
    }
  }

  const send = (buf) => socket.write(buf);
  const params = {};
  send(startupMessage(user, database));

  // ── authentication ──
  let scram = null;
  for (;;) {
    const m = await withTimeout(reader.next(), connectTimeoutMs, "authentication", () => socket.destroy());
    if (m.type === "E") {
      socket.destroy();
      throw serverError(m.body);
    }
    if (m.type === "N") continue;
    if (m.type !== "R") {
      socket.destroy();
      throw new PgError(`Unexpected message "${m.type}" during authentication.`, { wire: true });
    }
    const code = m.body.readInt32BE(0);
    if (code === 0) break;
    if (code === 3) {
      // The password itself: only on an encrypted channel, or to this very machine.
      if (!passwordMayTravel({ encrypted, host })) {
        socket.destroy();
        throw new PgError(`The server at ${host} asks for the password in clear on an unencrypted connection: refused, nothing was sent.`, { wire: true });
      }
      send(message("p", cstr(password)));
    } else if (code === 5) {
      const salt = m.body.subarray(4, 8);
      const inner = createHash("md5").update(password + user).digest("hex");
      send(message("p", cstr(`md5${createHash("md5").update(Buffer.concat([Buffer.from(inner), salt])).digest("hex")}`)));
    } else if (code === 10) {
      const mechanisms = cstrings(m.body, 4);
      if (!mechanisms.includes("SCRAM-SHA-256")) {
        socket.destroy();
        throw new PgError(`The server offers no authentication this client knows (${mechanisms.join(", ")}).`, { wire: true });
      }
      const clientFirstBare = `n=,r=${randomBytes(18).toString("base64")}`;
      scram = { clientFirstBare };
      const first = Buffer.from(`n,,${clientFirstBare}`, "utf8");
      send(message("p", cstr("SCRAM-SHA-256"), int32(first.length), first));
    } else if (code === 11 && scram) {
      const serverFirst = m.body.subarray(4).toString("utf8");
      const { clientFinal, serverSignature } = scramFinal({ password, clientFirstBare: scram.clientFirstBare, serverFirst });
      scram.serverSignature = serverSignature;
      send(message("p", Buffer.from(clientFinal, "utf8")));
    } else if (code === 12 && scram) {
      const said = /(?:^|,)v=([^,]*)/.exec(m.body.subarray(4).toString("utf8"))?.[1] ?? "";
      const a = Buffer.from(said, "base64");
      const b = Buffer.from(scram.serverSignature, "base64");
      if (a.length !== b.length || !timingSafeEqual(a, b)) {
        socket.destroy();
        throw new PgError("The server could not prove it knows the password (SCRAM): refused, as if it were not the database.", { wire: true });
      }
    } else {
      socket.destroy();
      throw new PgError(`The server asks for an authentication this client does not speak (code ${code}).`, { wire: true });
    }
  }

  // ── until the server is ready ──
  for (;;) {
    const m = await withTimeout(reader.next(), connectTimeoutMs, "session start", () => socket.destroy());
    if (m.type === "Z") break;
    if (m.type === "E") {
      socket.destroy();
      throw serverError(m.body);
    }
    if (m.type === "S") {
      const [k, v] = cstrings(m.body);
      params[k] = v;
    }
  }

  let chain = Promise.resolve();
  let closed = false;
  /** One exchange at a time: the protocol answers in order, on one connection. */
  const exchange = (buf) => {
    const run = chain.then(async () => {
      if (closed) throw new PgError("This connection is closed.", { wire: true });
      send(buf);
      const results = [];
      let current = null;
      let error = null;
      for (;;) {
        const m = await withTimeout(reader.next(), queryTimeoutMs, "statement", () => socket.destroy());
        switch (m.type) {
          case "T":
            current = { names: rowDescription(m.body), rows: [] };
            break;
          case "D":
            (current ??= { names: [], rows: [] }).rows.push(dataRow(m.body, current.names));
            break;
          case "C": {
            const { command, rowCount } = tagOf(m.body);
            results.push({ rows: current?.rows ?? [], rowCount, command });
            current = null;
            break;
          }
          case "I":
            results.push({ rows: [], rowCount: null, command: null });
            break;
          case "E":
            error ??= serverError(m.body);
            break;
          case "S": {
            const [k, v] = cstrings(m.body);
            params[k] = v;
            break;
          }
          case "Z":
            if (error) {
              error.results = results;
              throw error;
            }
            return results;
          default:
            // ParseComplete, BindComplete, NoData, notices, notifications: nothing to keep.
            break;
        }
      }
    });
    chain = run.catch(() => {});
    return run;
  };

  return {
    parameters: params,
    encrypted,
    /** Several statements in ONE message: the server runs them in one implicit transaction. */
    simple: (text) => exchange(message("Q", cstr(text))),
    /** One statement with parameters, sent apart from its text (never interpolated). */
    async extended(text, values = []) {
      const texts = values.map(textOf);
      const bind = [cstr(""), cstr(""), int16(0), int16(texts.length)];
      for (const t of texts) {
        if (t === null) bind.push(int32(-1));
        else {
          const b = Buffer.from(t, "utf8");
          bind.push(int32(b.length), b);
        }
      }
      bind.push(int16(0));
      const results = await exchange(
        Buffer.concat([
          message("P", cstr(""), cstr(text), int16(0)),
          message("B", ...bind),
          message("D", Buffer.from("P", "ascii"), cstr("")),
          message("E", cstr(""), int32(0)),
          message("S"),
        ]),
      );
      return results.at(-1) ?? { rows: [], rowCount: null, command: null };
    },
    async close() {
      if (closed) return;
      closed = true;
      try {
        await chain;
        socket.end(message("X"));
      } catch {
        socket.destroy();
      }
    },
  };
}

/**
 * The executor of scripts/db/contract.mjs over the PostgreSQL protocol: connects on first use,
 * one exchange at a time. `batch` is atomic unless asked otherwise (one transaction, rolled back
 * on the first failure); not atomic, a failure carries `applied`, the statements already run.
 */
export function pgExecutor(url, opts = {}) {
  parseConnection(url); // an invalid URL is said now, before anything opens
  let client = null;
  const ready = async () => (client ??= await connect(url, opts));
  const one = (results) => results.at(-1) ?? { rows: [], rowCount: null, command: null };
  return {
    async query(text, params = []) {
      const c = await ready();
      return params.length ? c.extended(text, params) : one(await c.simple(text));
    },
    async batch(statements, { atomic = true } = {}) {
      const c = await ready();
      const done = [];
      if (atomic) {
        await c.simple("BEGIN");
        try {
          for (const s of statements) done.push(one(await c.simple(s)));
          await c.simple("COMMIT");
          return done;
        } catch (e) {
          await c.simple("ROLLBACK").catch(() => {});
          throw Object.assign(e, { applied: 0, failedStatement: done.length + 1 });
        }
      }
      for (const [i, s] of statements.entries()) {
        try {
          done.push(one(await c.simple(s)));
        } catch (e) {
          throw Object.assign(e, { applied: i, failedStatement: i + 1 });
        }
      }
      return done;
    },
    async close() {
      if (client) await client.close();
      client = null;
    },
  };
}
