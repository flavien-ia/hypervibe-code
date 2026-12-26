// zip.mjs - The files of an archive, as Forgejo serves what a run left behind (an artifact's
// archive, `/actions/artifacts/{id}/zip`, from v16): read whole in memory with Node's own zlib,
// nothing written to disk, nothing run. Only what an artifact's archive holds is read: files stored
// or deflated, without encryption; anything else is refused, never half read (rule 4 of
// scripts/forge/contract.mjs). Its only caller is the Forgejo module (index.mjs, artifact).

import { crc32, inflateRawSync } from "node:zlib";

const END = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

/** @returns {Map<string, Buffer>} each file of the archive by its path (folders left out)
 *  @throws Error when the archive cannot be read whole */
export function filesOf(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? []);
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i -= 1) {
    if (buf.readUInt32LE(i) === END) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("no end of a zip archive");
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const out = new Map();
  for (let n = 0; n < count; n += 1) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== CENTRAL) throw new Error("a damaged directory of the archive");
    const flags = buf.readUInt16LE(at + 8);
    const method = buf.readUInt16LE(at + 10);
    const crc = buf.readUInt32LE(at + 16);
    const packed = buf.readUInt32LE(at + 20);
    const size = buf.readUInt32LE(at + 24);
    const nameLength = buf.readUInt16LE(at + 28);
    const extra = buf.readUInt16LE(at + 30);
    const comment = buf.readUInt16LE(at + 32);
    const offset = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    at += 46 + nameLength + extra + comment;
    if (name.endsWith("/")) continue;
    if (flags & 1) throw new Error(`${name} is encrypted`);
    if (offset + 30 > buf.length || buf.readUInt32LE(offset) !== LOCAL) throw new Error(`${name}: a damaged entry of the archive`);
    const start = offset + 30 + buf.readUInt16LE(offset + 26) + buf.readUInt16LE(offset + 28);
    const raw = buf.subarray(start, start + packed);
    if (raw.length !== packed) throw new Error(`${name} is cut short`);
    let data;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = inflateRawSync(raw);
    else throw new Error(`${name} is packed in a way this reader does not know (${method})`);
    if (data.length !== size || (crc32(data) >>> 0) !== crc) throw new Error(`${name} does not match what the archive says of it`);
    out.set(name, data);
  }
  return out;
}
