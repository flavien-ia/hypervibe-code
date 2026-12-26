// fake-pg.mjs - A PostgreSQL server that lives in memory, for the recette of scripts/db/pg-wire.mjs.
//
// It speaks the protocol, v3.0, as far as the harness's client uses it: the TLS request (which it
// declines, or answers with nonsense on demand), the startup message, the password in clear, MD5
// and SCRAM-SHA-256 (its server side, written from RFC 5802), simple and extended queries,
// errors, and the end of the session. It answers from a table of statements: nothing is
// executed, and everything it RECEIVED is kept, bytes included, for the recette to inspect.

import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import net from "node:net";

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
const msg = (type, ...parts) => {
  const payload = Buffer.concat(parts);
  return Buffer.concat([Buffer.from(type, "ascii"), int32(payload.length + 4), payload]);
};
const errorResponse = (code, text) => msg("E", Buffer.from("S"), cstr("ERROR"), Buffer.from("V"), cstr("ERROR"), Buffer.from("C"), cstr(code), Buffer.from("M"), cstr(text), Buffer.from([0]));
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();

/** "SELECT 1 AS ok" and friends: {columns, rows, tag} or {error: {code, message}}. */
function builtIn(text) {
  const t = text.trim().replace(/\s+/g, " ").replace(/;$/, "");
  if (/^select 1 as ok$/i.test(t)) return { columns: ["ok"], rows: [["1"]], tag: "SELECT 1" };
  if (/^(begin|commit|rollback)$/i.test(t)) return { columns: [], rows: [], tag: t.toUpperCase() };
  if (/^insert into essai/i.test(t)) return { columns: [], rows: [], tag: "INSERT 0 1" };
  if (/^create table/i.test(t)) return { columns: [], rows: [], tag: "CREATE TABLE" };
  if (/^select \$1/i.test(t)) return "echo";
  if (/^select pg_sleep/i.test(t)) return "mute";
  return null;
}

/**
 * @param {{user?: string, password?: string, database?: string, auth?: "trust"|"cleartext"|"md5"|"scram",
 *          tlsAnswer?: "N"|"S"|"?", forgeServerSignature?: boolean, answers?: object}} [o]
 */
export async function fakePg({ user = "essai", password = "mot-de-passe-du-faux", database = "base", auth = "scram", tlsAnswer = "N", forgeServerSignature = false, answers = {} } = {}) {
  const log = { startups: [], queries: [], raw: [], sessions: 0 };
  const sockets = new Set();

  const answerOf = (text, params) => {
    const key = text.trim().replace(/\s+/g, " ").replace(/;$/, "");
    const own = answers[key];
    const a = typeof own === "function" ? own(params) : own ?? builtIn(text);
    if (a === "echo") return { columns: params.map((_, i) => `p${i + 1}`), rows: [params], tag: "SELECT 1" };
    if (a) return a;
    return { error: { code: "42601", message: `syntax error at or near "${key.split(" ")[0]}"` } };
  };

  const session = (sock) => {
    log.sessions += 1;
    sockets.add(sock);
    sock.on("close", () => sockets.delete(sock));
    sock.on("error", () => {});
    let buf = Buffer.alloc(0);
    let phase = "startup";
    let scram = null;
    let md5salt = null;
    let parsed = null;
    let bound = [];
    let skipping = false;
    let mute = false;

    const send = (b) => {
      if (!sock.destroyed) sock.write(b);
    };
    const ready = () => send(msg("Z", Buffer.from("I")));
    const describe = (a) => (a.columns.length ? msg("T", int16(a.columns.length), ...a.columns.flatMap((c) => [cstr(c), int32(0), int16(0), int32(25), int16(-1), int32(-1), int16(0)])) : msg("n"));
    const rowsAndTag = (a) =>
      Buffer.concat([
        ...a.rows.map((row) => msg("D", int16(row.length), ...row.flatMap((v) => (v === null ? [int32(-1)] : [int32(Buffer.byteLength(v)), Buffer.from(v, "utf8")])))),
        msg("C", cstr(a.tag)),
      ]);
    const resultOf = (a) => Buffer.concat([...(a.columns.length ? [describe(a)] : []), rowsAndTag(a)]);
    const authOk = () => {
      send(Buffer.concat([msg("R", int32(0)), msg("S", cstr("server_version"), cstr("16.4")), msg("S", cstr("client_encoding"), cstr("UTF8")), msg("K", int32(4242), int32(99)), msg("Z", Buffer.from("I"))]));
      phase = "ready";
    };
    const badPassword = () => {
      send(errorResponse("28P01", `password authentication failed for user "${user}"`));
      sock.end();
    };

    const onStartup = (body) => {
      const code = body.readInt32BE(0);
      if (code === 80877103) {
        if (tlsAnswer === "N") send(Buffer.from("N"));
        else if (tlsAnswer === "S") send(Buffer.from("SX")); // yes, then a byte before any handshake
        else send(Buffer.from("?"));
        return;
      }
      const fields = body.subarray(4).toString("utf8").split("\0");
      const startup = {};
      for (let i = 0; i + 1 < fields.length; i += 2) if (fields[i]) startup[fields[i]] = fields[i + 1];
      log.startups.push(startup);
      if (startup.user !== user) return badPassword();
      if (startup.database !== database) {
        send(errorResponse("3D000", `database "${startup.database}" does not exist`));
        return sock.end();
      }
      phase = "auth";
      if (auth === "trust") return authOk();
      if (auth === "cleartext") return send(msg("R", int32(3)));
      if (auth === "md5") {
        md5salt = randomBytes(4);
        return send(msg("R", int32(5), md5salt));
      }
      send(msg("R", int32(10), cstr("SCRAM-SHA-256"), Buffer.from([0])));
    };

    const onPassword = (body) => {
      if (auth === "cleartext") {
        const given = body.subarray(0, body.indexOf(0)).toString("utf8");
        return given === password ? authOk() : badPassword();
      }
      if (auth === "md5") {
        const inner = createHash("md5").update(password + user).digest("hex");
        const want = `md5${createHash("md5").update(Buffer.concat([Buffer.from(inner), md5salt])).digest("hex")}`;
        return body.subarray(0, body.indexOf(0)).toString("utf8") === want ? authOk() : badPassword();
      }
      if (!scram) {
        // SASLInitialResponse: mechanism, length, client-first-message
        const end = body.indexOf(0);
        const first = body.subarray(end + 5).toString("utf8");
        const clientFirstBare = first.replace(/^n,,/, "");
        const clientNonce = /(?:^|,)r=([^,]*)/.exec(clientFirstBare)?.[1] ?? "";
        const salt = randomBytes(16);
        const iterations = 4096;
        const nonce = `${clientNonce}${randomBytes(12).toString("base64")}`;
        const serverFirst = `r=${nonce},s=${salt.toString("base64")},i=${iterations}`;
        const salted = pbkdf2Sync(Buffer.from(password, "utf8"), salt, iterations, 32, "sha256");
        scram = { clientFirstBare, serverFirst, nonce, salted };
        return send(msg("R", int32(11), Buffer.from(serverFirst, "utf8")));
      }
      const clientFinal = body.toString("utf8");
      const withoutProof = clientFinal.replace(/,p=[^,]*$/, "");
      const proof = Buffer.from(/,p=([^,]*)$/.exec(clientFinal)?.[1] ?? "", "base64");
      if (!withoutProof.includes(`r=${scram.nonce}`)) return badPassword();
      const authMessage = `${scram.clientFirstBare},${scram.serverFirst},${withoutProof}`;
      const clientKeyWanted = hmac(scram.salted, "Client Key");
      const storedKey = createHash("sha256").update(clientKeyWanted).digest();
      const signature = hmac(storedKey, authMessage);
      const clientKey = Buffer.from(proof.map((x, i) => x ^ signature[i]));
      if (proof.length !== 32 || !createHash("sha256").update(clientKey).digest().equals(storedKey)) return badPassword();
      const serverSignature = forgeServerSignature ? randomBytes(32) : hmac(hmac(scram.salted, "Server Key"), authMessage);
      send(msg("R", int32(12), Buffer.from(`v=${serverSignature.toString("base64")}`, "utf8")));
      authOk();
    };

    const onSimple = (body) => {
      const text = body.subarray(0, body.indexOf(0)).toString("utf8");
      log.queries.push({ protocol: "simple", text });
      const statements = text.split(";").map((s) => s.trim()).filter(Boolean);
      if (!statements.length) {
        send(msg("I"));
        return ready();
      }
      for (const s of statements) {
        const a = answerOf(s, []);
        if (a === "mute" || a.mute) {
          mute = true;
          return;
        }
        if (a.error) {
          send(errorResponse(a.error.code, a.error.message));
          break;
        }
        send(resultOf(a));
      }
      ready();
    };

    const onExtended = (type, body) => {
      if (type === "S") {
        skipping = false;
        return ready();
      }
      if (skipping) return;
      if (type === "P") {
        const nameEnd = body.indexOf(0);
        const textEnd = body.indexOf(0, nameEnd + 1);
        parsed = body.subarray(nameEnd + 1, textEnd).toString("utf8");
        return send(msg("1"));
      }
      if (type === "B") {
        let i = body.indexOf(0) + 1;
        i = body.indexOf(0, i) + 1;
        const formats = body.readInt16BE(i);
        i += 2 + formats * 2;
        const n = body.readInt16BE(i);
        i += 2;
        bound = [];
        for (let k = 0; k < n; k += 1) {
          const len = body.readInt32BE(i);
          i += 4;
          bound.push(len < 0 ? null : body.subarray(i, i + len).toString("utf8"));
          if (len > 0) i += len;
        }
        log.queries.push({ protocol: "extended", text: parsed, params: bound });
        return send(msg("2"));
      }
      if (type === "D") {
        const a = answerOf(parsed, bound);
        if (a.error) {
          send(errorResponse(a.error.code, a.error.message));
          skipping = true;
          return;
        }
        return send(describe(a));
      }
      if (type === "E") return send(rowsAndTag(answerOf(parsed, bound)));
    };

    sock.on("data", (chunk) => {
      log.raw.push(Buffer.from(chunk));
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        if (mute) return;
        if (phase === "startup") {
          if (buf.length < 4) return;
          const len = buf.readInt32BE(0);
          if (buf.length < len) return;
          const body = buf.subarray(4, len);
          buf = buf.subarray(len);
          onStartup(body);
          continue;
        }
        if (buf.length < 5) return;
        const type = String.fromCharCode(buf[0]);
        const len = buf.readInt32BE(1);
        if (buf.length < 1 + len) return;
        const body = buf.subarray(5, 1 + len);
        buf = buf.subarray(1 + len);
        if (type === "X") return sock.end();
        if (phase === "auth" && type === "p") onPassword(body);
        else if (phase === "ready" && type === "Q") onSimple(body);
        else if (phase === "ready" && "PBDES".includes(type)) onExtended(type, body);
      }
    });
  };

  const server = net.createServer(session);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    port,
    log,
    user,
    password,
    database,
    /** The connection URL of this server, with what the case needs changed. */
    url: ({ withPassword = password, sslmode = "disable", host = "127.0.0.1", db = database } = {}) =>
      `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(withPassword)}@${host}:${port}/${encodeURIComponent(db)}${sslmode ? `?sslmode=${sslmode}` : ""}`,
    received: () => Buffer.concat(log.raw),
    close: () =>
      new Promise((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}
