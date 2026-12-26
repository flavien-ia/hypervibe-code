// image.mjs - Assembling a container image WITHOUT building it, and speaking to a registry through
// its HTTP protocol (OCI distribution). Node alone: no Docker, no privilege, no dependency.
//
// This file runs INSIDE the site's build task (delivered in its arguments, beside task.mjs) and
// on the person's machine (builder.mjs: the commit's archive pushed, the task's report read).
// Three parts:
//   1. the layer: a tar archive (ustar, PAX headers for long names) written from folders, owners
//      set in the headers (no real chown), its digest computed; and a tar read back or unpacked
//      (the commit's archive, as `git archive` writes it);
//   2. the registry: token (Bearer, or Basic), blobs and manifests read and pushed;
//   3. the image: the base image's layers, unchanged, plus ONE layer, a configuration derived from
//      the base's, and a manifest in the base's own format; and a small artifact (one blob under a
//      tag), which carries the commit's archive to the task and the task's report back.
//
// Tried on a real account on 20/11/2026: a Next.js site built in a Serverless Job, its image of
// five layers pushed this way, and served by Serverless Containers. A secret never enters an error's message nor a line said: only the
// Authorization header of the token request.

import { createHash } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

// ── digests ─────────────────────────────────────────────────────────────────
export const sha256 = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const DIGEST = /^sha256:[0-9a-f]{64}$/;

// ── 1. the layer (tar) ──────────────────────────────────────────────────────
const BLOCK = 512;

function octal(value, length) {
  const s = Math.trunc(value).toString(8).padStart(length - 1, "0");
  if (s.length > length - 1) throw new Error(`a value too large for a tar header: ${value}`);
  return `${s}\0`;
}

/** A name cut to 100 bytes at most (the real name then travels in the PAX header). */
function short(name) {
  let s = name;
  while (Buffer.byteLength(s, "utf8") > 100) s = s.slice(0, -1);
  return s;
}

/** One ustar header of 512 bytes. `type`: "0" a file, "5" a folder, "2" a symbolic link, "x" PAX. */
export function tarHeader({ name, mode, uid, gid, size, mtime, type, link = "" }) {
  const b = Buffer.alloc(BLOCK);
  const n = Buffer.from(name, "utf8");
  const l = Buffer.from(link, "utf8");
  if (n.length > 100 || l.length > 100) throw new Error("a name or a link of more than 100 bytes without a PAX header");
  n.copy(b, 0);
  b.write(octal(mode & 0o7777, 8), 100, "latin1");
  b.write(octal(uid, 8), 108, "latin1");
  b.write(octal(gid, 8), 116, "latin1");
  b.write(octal(size, 12), 124, "latin1");
  b.write(octal(mtime, 12), 136, "latin1");
  b.fill(0x20, 148, 156);
  b.write(type, 156, "latin1");
  l.copy(b, 157);
  b.write("ustar\0", 257, "latin1");
  b.write("00", 263, "latin1");
  let sum = 0;
  for (const o of b) sum += o;
  b.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  return b;
}

/** One PAX record: "<length> <key>=<value>\n", the length counting the whole record. */
export function paxRecord(key, value) {
  const body = Buffer.from(` ${key}=${value}\n`, "utf8");
  let length = body.length + 1;
  while (String(length).length + body.length !== length) length = String(length).length + body.length;
  return Buffer.concat([Buffer.from(String(length), "latin1"), body]);
}

const padding = (size) => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);

/** An entry's header blocks: a PAX header first when its name or its link is over 100 bytes. */
export function entryHeaders(entry, { uid, gid, mtime }) {
  const blocks = [];
  const pax = [];
  if (Buffer.byteLength(entry.name, "utf8") > 100) pax.push(paxRecord("path", entry.name));
  if (entry.link && Buffer.byteLength(entry.link, "utf8") > 100) pax.push(paxRecord("linkpath", entry.link));
  if (pax.length) {
    const data = Buffer.concat(pax);
    blocks.push(tarHeader({ name: short(`PaxHeaders.0/${entry.name.replace(/\/$/, "").split("/").pop()}`), mode: 0o644, uid, gid, size: data.length, mtime, type: "x" }), data, padding(data.length));
  }
  const type = entry.type === "dir" ? "5" : entry.type === "link" ? "2" : "0";
  blocks.push(tarHeader({ name: short(entry.name), mode: entry.mode, uid, gid, size: entry.type === "file" ? entry.size : 0, mtime, type, link: entry.link ? short(entry.link) : "" }));
  return blocks;
}

/** A folder's entries, under a prefix of the image (no leading "/", e.g. "app"): folders (their
 *  name ends with "/"), files and symbolic links, read without following the links. */
export function listTree(root, prefix) {
  const out = [];
  const visit = (dir, name) => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const path = join(dir, e.name);
      const inside = `${name}/${e.name}`;
      const st = lstatSync(path);
      if (st.isSymbolicLink()) out.push({ name: inside, type: "link", link: readlinkSync(path).replace(/\\/g, "/"), mode: 0o777 });
      else if (st.isDirectory()) {
        out.push({ name: `${inside}/`, type: "dir", mode: 0o755 });
        visit(path, inside);
      } else if (st.isFile()) out.push({ name: inside, type: "file", path, size: st.size, mode: st.mode & 0o111 ? 0o755 : 0o644 });
      // anything else (a pipe, a device) has no place in a build's output: left out
    }
  };
  visit(root, prefix.replace(/^\/+|\/+$/g, ""));
  return out;
}

/** The entries of the site's layer: Next.js's standalone output under /app, its static files
 *  under /app/.next/static, its public folder under /app/public (what the module's Dockerfile
 *  copies). Every parent folder has its entry; a name appears once. */
export function siteEntries({ standalone, statics = null, publics = null, root = "app" }) {
  const byName = new Map();
  const add = (e) => {
    if (!byName.has(e.name)) byName.set(e.name, e);
  };
  add({ name: `${root}/`, type: "dir", mode: 0o755 });
  for (const e of listTree(standalone, root)) add(e);
  if (statics) {
    add({ name: `${root}/.next/`, type: "dir", mode: 0o755 });
    add({ name: `${root}/.next/static/`, type: "dir", mode: 0o755 });
    for (const e of listTree(statics, `${root}/.next/static`)) add(e);
  }
  if (publics) {
    add({ name: `${root}/public/`, type: "dir", mode: 0o755 });
    for (const e of listTree(publics, `${root}/public`)) add(e);
  }
  return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The entries of a process's layer: its folder whole under /app (its code, what its build made,
 *  its node_modules and their links), every parent folder with its entry (21/11/2026). */
export function folderEntries({ folder, root = "app" }) {
  const byName = new Map([[`${root}/`, { name: `${root}/`, type: "dir", mode: 0o755 }]]);
  for (const e of listTree(folder, root)) if (!byName.has(e.name)) byName.set(e.name, e);
  return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** Writes the layer's tar into a file, entry after entry, and returns its digest (the one of the
 *  UNCOMPRESSED tar: the `diff_id` of the image's configuration). */
export function writeLayer(entries, file, { uid = 1000, gid = 1000, mtime = 0 } = {}) {
  const hash = createHash("sha256");
  const fd = openSync(file, "w");
  let size = 0;
  const write = (b) => {
    if (!b.length) return;
    writeSync(fd, b);
    hash.update(b);
    size += b.length;
  };
  const count = { files: 0, dirs: 0, links: 0, absoluteLinks: 0 };
  try {
    for (const e of entries) {
      if (e.type === "file") {
        const content = readFileSync(e.path);
        for (const b of entryHeaders({ ...e, size: content.length }, { uid, gid, mtime })) write(b);
        write(content);
        write(padding(content.length));
        count.files += 1;
      } else {
        for (const b of entryHeaders(e, { uid, gid, mtime })) write(b);
        if (e.type === "link") {
          count.links += 1;
          if (e.link.startsWith("/")) count.absoluteLinks += 1;
        } else count.dirs += 1;
      }
    }
    write(Buffer.alloc(BLOCK * 2));
  } finally {
    closeSync(fd);
  }
  return { diffId: `sha256:${hash.digest("hex")}`, size, ...count };
}

/** The compressed layer, as the registry receives it: its bytes, its digest, its size. */
export function compressLayer(tarFile) {
  const bytes = gzipSync(readFileSync(tarFile), { level: 6 });
  return { bytes, digest: sha256(bytes), size: bytes.length };
}

/** Reads a tar: [{name, type, size, link, mode, uid, gid, data}], each header's checksum checked.
 *  It reads what this file writes and what `git archive` writes: the ustar `prefix` field (a name
 *  up to 255 bytes), PAX headers (longer ones), and git's global header, skipped. */
export function readTar(bytes) {
  const out = [];
  let pax = {};
  for (let i = 0; i + BLOCK <= bytes.length; ) {
    const h = bytes.subarray(i, i + BLOCK);
    if (h.every((o) => o === 0)) break;
    const text = (start, length) => {
      const end = h.indexOf(0, start);
      return h.subarray(start, end >= 0 && end < start + length ? end : start + length).toString("utf8");
    };
    const number = (start, length) => Number.parseInt(text(start, length).trim() || "0", 8);
    let sum = 0;
    for (let k = 0; k < BLOCK; k += 1) sum += k >= 148 && k < 156 ? 0x20 : h[k];
    if (sum !== number(148, 8)) throw new Error(`a tar header's checksum is wrong at byte ${i}`);
    const size = number(124, 12);
    const type = text(156, 1) || "0";
    const data = bytes.subarray(i + BLOCK, i + BLOCK + size);
    i += BLOCK + size + ((BLOCK - (size % BLOCK)) % BLOCK);
    if (type === "g") continue; // git's global header (the commit's identifier): nothing of an entry
    if (type === "x") {
      pax = {};
      for (let p = 0; p < data.length; ) {
        const space = data.indexOf(0x20, p);
        const length = Number(data.subarray(p, space).toString("latin1"));
        if (!(length > 0)) break;
        const line = data.subarray(space + 1, p + length - 1).toString("utf8");
        const equal = line.indexOf("=");
        pax[line.slice(0, equal)] = line.slice(equal + 1);
        p += length;
      }
      continue;
    }
    const prefix = text(257, 5) === "ustar" ? text(345, 155) : "";
    out.push({
      name: pax.path ?? (prefix ? `${prefix}/${text(0, 100)}` : text(0, 100)),
      type: type === "5" ? "dir" : type === "2" ? "link" : "file",
      size,
      link: pax.linkpath ?? text(157, 100),
      mode: number(100, 8),
      uid: number(108, 8),
      gid: number(116, 8),
      data: type === "0" || type === "\0" ? data : null,
    });
    pax = {};
  }
  return out;
}

/** Unpacks a gzipped tar (the commit's archive) into a folder: files, folders, symbolic links,
 *  the executable bit kept. A name that would leave the folder is refused. Returns what it wrote. */
export function unpackArchive(gz, dir) {
  const root = resolve(dir);
  const count = { files: 0, dirs: 0, links: 0 };
  mkdirSync(root, { recursive: true });
  for (const e of readTar(gunzipSync(gz))) {
    const rel = e.name.replace(/\/+$/, "");
    if (!rel) continue;
    const target = resolve(root, rel);
    if (target !== root && !target.startsWith(root + sep)) throw new Error(`the archive names a path outside its folder: ${e.name.slice(0, 120)}`);
    if (e.type === "dir") {
      mkdirSync(target, { recursive: true });
      count.dirs += 1;
    } else if (e.type === "link") {
      mkdirSync(dirname(target), { recursive: true });
      symlinkSync(e.link, target);
      count.links += 1;
    } else {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, e.data ?? Buffer.alloc(0), { mode: e.mode & 0o111 ? 0o755 : 0o644 });
      count.files += 1;
    }
  }
  return count;
}

// ── 2. the registry ─────────────────────────────────────────────────────────
export class RegistryError extends Error {
  constructor(step, message, status = null) {
    super(message);
    this.step = step;
    this.status = status;
  }
}

export const TYPES = Object.freeze({
  ociIndex: "application/vnd.oci.image.index.v1+json",
  dockerList: "application/vnd.docker.distribution.manifest.list.v2+json",
  ociManifest: "application/vnd.oci.image.manifest.v1+json",
  dockerManifest: "application/vnd.docker.distribution.manifest.v2+json",
  ociConfig: "application/vnd.oci.image.config.v1+json",
  ociLayerGzip: "application/vnd.oci.image.layer.v1.tar+gzip",
  dockerLayerGzip: "application/vnd.docker.image.rootfs.diff.tar.gzip",
  ociLayerTar: "application/vnd.oci.image.layer.v1.tar",
});
const ACCEPT = [TYPES.ociManifest, TYPES.dockerManifest, TYPES.ociIndex, TYPES.dockerList].join(", ");

/** The parameters of a `WWW-Authenticate` challenge: { scheme, realm, service, scope }. */
export function readChallenge(header) {
  const text = String(header ?? "");
  const scheme = (/^\s*(\w+)/.exec(text)?.[1] ?? "").toLowerCase();
  const params = {};
  for (const m of text.matchAll(/(\w+)="([^"]*)"/g)) params[m[1].toLowerCase()] = m[2];
  return { scheme, ...params };
}

/**
 * One repository of a registry. `host`: "rg.fr-par.scw.cloud" (https), or a whole address for a
 * recette. `credentials`: { user, secret } or null (an anonymous read, Docker Hub). `actions`:
 * what the token asks for ("pull" or "pull,push"). `pauses`: the seconds before each request for a
 * token, in milliseconds (a key just made may be refused for a few seconds).
 */
export function openRegistry({ host, repository, credentials = null, actions = "pull,push", fetchImpl = fetch, pauses = [0, 3000, 8000] }) {
  const base = /^https?:\/\//.test(host) ? host.replace(/\/+$/, "") : `https://${host}`;
  const v2 = `${base}/v2/${repository}`;
  let token = null;
  let basic = false;
  const asBasic = () => `Basic ${Buffer.from(`${credentials.user}:${credentials.secret}`, "utf8").toString("base64")}`;
  const absolute = (location) => new URL(location, `${base}/`).href;
  const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

  async function authenticate(challenge) {
    const d = readChallenge(challenge);
    if (d.scheme === "basic") {
      if (!credentials) throw new RegistryError("token", `${base} asks for a sign-in and none is given`, 401);
      basic = true;
      return;
    }
    if (d.scheme !== "bearer" || !d.realm) throw new RegistryError("token", `${base} refused without saying how to sign in (WWW-Authenticate: ${String(challenge ?? "").slice(0, 120) || "absent"})`, 401);
    const u = new URL(d.realm);
    if (d.service) u.searchParams.set("service", d.service);
    u.searchParams.set("scope", d.scope || `repository:${repository}:${actions}`);
    let last = null;
    for (const pause of pauses) {
      await sleep(pause);
      let r;
      try {
        r = await fetchImpl(u.href, { headers: credentials ? { Authorization: asBasic() } : {} });
      } catch (e) {
        last = new RegistryError("token", `the token service of ${base} could not be reached (${e?.cause?.code ?? e?.message ?? "network"})`);
        continue;
      }
      const text = await r.text().catch(() => "");
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      const value = json?.token ?? json?.access_token ?? null;
      if (r.ok && value) {
        token = value;
        return;
      }
      last = new RegistryError("token", `the token service of ${base} answered ${r.status}${r.ok ? " without a token" : ""} for ${repository} (${String(json?.message ?? json?.details ?? text).slice(0, 160)})`, r.status);
    }
    throw last;
  }

  /** One request to the registry: at the first 401 the token is asked for, then the request sent again. */
  async function call(method, url, { headers = {}, body } = {}) {
    for (let turn = 0; ; turn += 1) {
      const h = { ...headers };
      if (token) h.Authorization = `Bearer ${token}`;
      else if (basic) h.Authorization = asBasic();
      let r;
      try {
        r = await fetchImpl(url, { method, headers: h, body, redirect: "manual" });
      } catch (e) {
        throw new RegistryError("network", `${base} could not be reached (${method} ${new URL(url).pathname}: ${e?.cause?.code ?? e?.message ?? "network"})`);
      }
      if (r.status !== 401 || turn >= 1) return r;
      await r.arrayBuffer().catch(() => null);
      token = null;
      await authenticate(r.headers.get("www-authenticate"));
    }
  }

  const refusal = async (r, step, what) => new RegistryError(step, `${what}: ${base} answered ${r.status} (${(await r.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 200)})`, r.status);

  /** An answer's bytes, a redirection followed WITHOUT the sign-in header (Docker Hub's blobs are
   *  served by another host). */
  async function bytesOf(r, step, what) {
    let res = r;
    for (let hop = 0; [301, 302, 303, 307, 308].includes(res.status) && hop < 5; hop += 1) {
      const location = absolute(res.headers.get("location"));
      await res.arrayBuffer().catch(() => null);
      res = new URL(location).origin === new URL(base).origin ? await call("GET", location) : await fetchImpl(location, { redirect: "manual" });
    }
    if (!res.ok) throw await refusal(res, step, what);
    return Buffer.from(await res.arrayBuffer());
  }

  return {
    repository,
    base,
    /** Does the repository answer to these credentials? (its list of tags read: 200, or 404 for a
     *  repository still empty, both mean "yes") */
    async open() {
      const r = await call("GET", `${v2}/tags/list`);
      await r.arrayBuffer().catch(() => null);
      if (r.status === 200 || r.status === 404) return true;
      throw new RegistryError("token", `${base} refuses access to ${repository} (${r.status})`, r.status);
    },
    async hasBlob(digest) {
      const r = await call("HEAD", `${v2}/blobs/${digest}`);
      await r.arrayBuffer().catch(() => null);
      if (r.status === 200) return true;
      if (r.status === 404) return false;
      // A redirection to the storage: the blob is there.
      if ([301, 302, 307, 308].includes(r.status)) return true;
      throw new RegistryError("blob", `whether ${digest.slice(0, 19)} is in ${repository} could not be read (${r.status})`, r.status);
    },
    async readBlob(digest) {
      const bytes = await bytesOf(await call("GET", `${v2}/blobs/${digest}`), "blob", `reading the blob ${digest.slice(0, 19)} of ${repository}`);
      if (sha256(bytes) !== digest) throw new RegistryError("blob", `the blob ${digest.slice(0, 19)} of ${repository} does not carry its digest (${bytes.length} bytes received)`);
      return bytes;
    },
    /** Pushes a blob: nothing when it is already there; else POST then PUT (one upload), and as a
     *  fallback POST, PATCH, PUT. Returns { already, mode }. */
    async pushBlob(bytes, digest = sha256(bytes)) {
      if (!DIGEST.test(digest)) throw new RegistryError("blob", "a blob's digest is malformed");
      if (await this.hasBlob(digest)) return { already: true, mode: null };
      const start = async () => {
        const r = await call("POST", `${v2}/blobs/uploads/`);
        if (r.status !== 202 || !r.headers.get("location")) throw await refusal(r, "blob", `opening an upload in ${repository}`);
        await r.arrayBuffer().catch(() => null);
        return absolute(r.headers.get("location"));
      };
      const end = (location) => `${location}${location.includes("?") ? "&" : "?"}digest=${encodeURIComponent(digest)}`;
      let location = await start();
      let r = await call("PUT", end(location), { headers: { "Content-Type": "application/octet-stream" }, body: bytes });
      if (r.status === 201) {
        await r.arrayBuffer().catch(() => null);
        return { already: false, mode: "put" };
      }
      const first = await refusal(r, "blob", `uploading the blob ${digest.slice(0, 19)} (${bytes.length} bytes) to ${repository}`);
      if ([401, 403].includes(r.status)) throw first;
      location = await start();
      r = await call("PATCH", location, { headers: { "Content-Type": "application/octet-stream", "Content-Range": `0-${bytes.length - 1}` }, body: bytes });
      if (r.status !== 202) throw new RegistryError("blob", `${first.message}; then, as a fallback: ${(await refusal(r, "blob", "the upload by PATCH")).message}`, r.status);
      location = absolute(r.headers.get("location") ?? location);
      await r.arrayBuffer().catch(() => null);
      r = await call("PUT", end(location));
      if (r.status !== 201) throw await refusal(r, "blob", `closing the upload of the blob ${digest.slice(0, 19)} in ${repository}`);
      await r.arrayBuffer().catch(() => null);
      return { already: false, mode: "patch" };
    },
    /** A manifest by its tag or its digest: { bytes, json, mediaType, digest }; null when
     *  `absentOk` and the registry has none under that name. */
    async readManifest(ref, { absentOk = false } = {}) {
      const r = await call("GET", `${v2}/manifests/${ref}`, { headers: { Accept: ACCEPT } });
      if (r.status === 404 && absentOk) {
        await r.arrayBuffer().catch(() => null);
        return null;
      }
      if (!r.ok) throw await refusal(r, "manifest", `reading the manifest ${String(ref).slice(0, 60)} of ${repository}`);
      const bytes = Buffer.from(await r.arrayBuffer());
      const digest = sha256(bytes);
      if (DIGEST.test(ref) && digest !== ref) throw new RegistryError("manifest", `the manifest ${ref.slice(0, 19)} of ${repository} does not carry its digest`);
      let json;
      try {
        json = JSON.parse(bytes.toString("utf8"));
      } catch {
        throw new RegistryError("manifest", `the manifest ${String(ref).slice(0, 60)} of ${repository} is not JSON`);
      }
      return { bytes, json, mediaType: json.mediaType ?? String(r.headers.get("content-type") ?? "").split(";")[0].trim(), digest };
    },
    async pushManifest(ref, bytes, mediaType) {
      const r = await call("PUT", `${v2}/manifests/${ref}`, { headers: { "Content-Type": mediaType }, body: bytes });
      if (r.status !== 201 && r.status !== 200) throw await refusal(r, "manifest", `pushing the manifest ${ref} to ${repository}`);
      await r.arrayBuffer().catch(() => null);
      const said = r.headers.get("docker-content-digest");
      const computed = sha256(bytes);
      if (said && said !== computed) throw new RegistryError("manifest", `the registry names another digest (${said.slice(0, 19)}) than the pushed manifest's (${computed.slice(0, 19)})`);
      return { digest: computed, confirmedByRegistry: Boolean(said) };
    },
  };
}

// ── 3. the image ────────────────────────────────────────────────────────────
/** "docker.io/library/node@sha256:..." or "docker.io/library/node:22-alpine": { host, repository, ref }. */
export function parseReference(image) {
  const m = /^([a-z0-9.-]+(?::\d+)?)\/([a-z0-9._/-]+?)(?:@(sha256:[0-9a-f]{64})|:([\w][\w.-]{0,127}))$/.exec(String(image ?? ""));
  if (!m) throw new Error(`not an image reference: ${image}`);
  return { host: m[1] === "docker.io" ? "registry-1.docker.io" : m[1], repository: m[2], ref: m[3] ?? m[4] };
}

/** A platform's manifest in an index: its descriptor. */
export function pickPlatform(index, { os = "linux", architecture = "amd64" } = {}) {
  const d = (index?.manifests ?? []).find((m) => m.platform?.os === os && m.platform?.architecture === architecture && !m.platform?.variant);
  if (!d) throw new RegistryError("base", `the base image has no ${os}/${architecture} version`);
  return d;
}

/** The base image read at its source: its manifest (the platform's) and its configuration. */
export async function readBase(source, ref, platform) {
  let m = await source.readManifest(ref);
  if (m.mediaType === TYPES.ociIndex || m.mediaType === TYPES.dockerList || Array.isArray(m.json.manifests)) {
    m = await source.readManifest(pickPlatform(m.json, platform).digest);
  }
  if (!m.json?.config?.digest || !Array.isArray(m.json.layers)) throw new RegistryError("base", "the base image's manifest has no configuration or no layers");
  const configBytes = await source.readBlob(m.json.config.digest);
  return { manifest: m.json, mediaType: m.mediaType, digest: m.digest, config: JSON.parse(configBytes.toString("utf8")), configBytes };
}

/** The site's image configuration: the base's, one layer more, and how it runs (variables,
 *  working folder, user, command, port). The base's is never changed. */
export function imageConfig(base, { diffId, env = {}, workdir, user, command, port, createdAt, by = "hypervibe" }) {
  if (!DIGEST.test(diffId)) throw new Error("a diff_id is malformed");
  const c = JSON.parse(JSON.stringify(base));
  c.config ??= {};
  const variables = new Map((c.config.Env ?? []).map((line) => [line.split("=")[0], line]));
  for (const [k, v] of Object.entries(env)) variables.set(k, `${k}=${v}`);
  c.config.Env = [...variables.values()];
  if (workdir) c.config.WorkingDir = workdir;
  if (user) c.config.User = user;
  if (command) c.config.Cmd = [...command];
  if (port) c.config.ExposedPorts = { ...(c.config.ExposedPorts ?? {}), [`${port}/tcp`]: {} };
  c.rootfs = { type: "layers", diff_ids: [...(c.rootfs?.diff_ids ?? []), diffId] };
  c.history = [...(c.history ?? []), { created: createdAt, created_by: `${by}: the site's layer (standalone output)`, comment: by }];
  c.created = createdAt;
  return c;
}

/** The site's image manifest, in the format of the base's. */
export function imageManifest(base, mediaType, { config, layer }) {
  const oci = mediaType !== TYPES.dockerManifest;
  return {
    schemaVersion: 2,
    mediaType: oci ? TYPES.ociManifest : TYPES.dockerManifest,
    config: { mediaType: base.config.mediaType ?? (oci ? TYPES.ociConfig : "application/vnd.docker.container.image.v1+json"), size: config.size, digest: config.digest },
    layers: [...base.layers.map((l) => ({ mediaType: l.mediaType, size: l.size, digest: l.digest })), { mediaType: oci ? TYPES.ociLayerGzip : TYPES.dockerLayerGzip, size: layer.size, digest: layer.digest }],
  };
}

/**
 * Assembles and pushes: the base's layers copied when the repository lacks them, the site's layer,
 * the configuration, the manifest under its tag. Returns what was done, read back at the registry.
 * @param {{source, destination, base: string, platform?, layer: {bytes: Buffer, digest: string, size: number},
 *          diffId: string, tag: string, settings: object, createdAt: string, say?: (line: string) => void}} o
 */
export async function pushImage({ source, destination, base, platform, layer, diffId, tag, settings, createdAt, say = () => {} }) {
  const b = await readBase(source, base, platform);
  say(`base image read: ${b.manifest.layers.length} layers, manifest ${b.digest.slice(0, 19)}`);
  let copied = 0;
  let already = 0;
  let copiedBytes = 0;
  for (const l of b.manifest.layers) {
    if (await destination.hasBlob(l.digest)) {
      already += 1;
      continue;
    }
    const bytes = await source.readBlob(l.digest);
    const r = await destination.pushBlob(bytes, l.digest);
    copied += 1;
    copiedBytes += bytes.length;
    say(`base layer copied: ${l.digest.slice(0, 19)}, ${bytes.length} bytes (${r.mode ?? "already there"})`);
  }
  const layerPush = await destination.pushBlob(layer.bytes, layer.digest);
  say(`the site's layer: ${layer.digest.slice(0, 19)}, ${layer.size} bytes (${layerPush.already ? "already there" : layerPush.mode})`);
  const config = imageConfig(b.config, { ...settings, diffId, createdAt });
  const configBytes = Buffer.from(JSON.stringify(config), "utf8");
  const configDigest = sha256(configBytes);
  await destination.pushBlob(configBytes, configDigest);
  const manifest = imageManifest(b.manifest, b.mediaType, { config: { digest: configDigest, size: configBytes.length }, layer });
  const manifestBytes = Buffer.from(JSON.stringify(manifest), "utf8");
  const pushed = await destination.pushManifest(tag, manifestBytes, manifest.mediaType);
  // Read back: the tag leads to this manifest.
  const back = await destination.readManifest(tag);
  if (back.digest !== pushed.digest) throw new RegistryError("manifest", `the tag ${tag} does not lead to the pushed manifest (${back.digest.slice(0, 19)} read, ${pushed.digest.slice(0, 19)} pushed)`);
  return {
    digest: pushed.digest,
    mediaType: manifest.mediaType,
    layers: manifest.layers.length,
    baseLayers: b.manifest.layers.length,
    copied,
    already,
    copiedBytes,
    layerMode: layerPush.mode,
    layerSize: layer.size,
    imageSize: manifest.layers.reduce((s, l) => s + l.size, 0),
    base: b.digest,
    user: config.config.User ?? null,
  };
}

// ── a small artifact: one blob under a tag ──────────────────────────────────
// What travels beside the image, through the same registry and the same key: the commit's archive
// (the person's machine pushes it, the task reads it) and the task's report (the task pushes it at
// each step, the person's machine reads it: a task's logs live where the harness does not read).
export async function pushArtifact(registry, tag, bytes) {
  const digest = sha256(bytes);
  await registry.pushBlob(bytes, digest);
  const config = Buffer.from(JSON.stringify({ architecture: "amd64", os: "linux", config: {}, rootfs: { type: "layers", diff_ids: [digest] } }), "utf8");
  const configDigest = sha256(config);
  await registry.pushBlob(config, configDigest);
  const manifest = Buffer.from(JSON.stringify({ schemaVersion: 2, mediaType: TYPES.ociManifest, config: { mediaType: TYPES.ociConfig, size: config.length, digest: configDigest }, layers: [{ mediaType: TYPES.ociLayerTar, size: bytes.length, digest }] }), "utf8");
  return { ...(await registry.pushManifest(tag, manifest, TYPES.ociManifest)), blob: digest, size: bytes.length };
}

/** The blob an artifact carries, its digest checked; null when `absentOk` and the tag is not there. */
export async function readArtifact(registry, tag, { absentOk = false } = {}) {
  const m = await registry.readManifest(tag, { absentOk });
  if (m === null) return null;
  const layer = m.json?.layers?.[0];
  if (!layer?.digest) throw new RegistryError("manifest", `the artifact ${tag} of ${registry.repository} carries nothing`);
  return registry.readBlob(layer.digest);
}

export const pushReport = (registry, tag, report) => pushArtifact(registry, tag, Buffer.from(JSON.stringify(report), "utf8"));
export async function readReport(registry, tag, { absentOk = false } = {}) {
  const bytes = await readArtifact(registry, tag, { absentOk });
  return bytes === null ? null : JSON.parse(bytes.toString("utf8"));
}
