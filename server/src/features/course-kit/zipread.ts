import { crc32, inflateRawSync } from 'node:zlib';

/**
 * A strict zip reader for hand-in packets: a packet comes from a student's server, so nothing in it is trusted. It reads
 * only what zip.ts writes: stored or deflated entries, plain ASCII names, no encryption, no zip64, no data descriptors needed. Every
 * length is checked against the buffer before it is used, every entry against a size cap (a small packet that inflates to a huge file
 * is refused before inflating: `maxOutputLength`), and every checksum against the data. Each local header must say what its central
 * record says (method, checksum, both sizes, name), no entry may defer its sizes to a data descriptor (flag bit 3), and the entries
 * must lie in order, one after another, with no overlap (so one stretch of bytes can't be read as two files). A packet that is anything
 * else is refused, never partly read. Nothing here touches the disk.
 */
export const ZIP_LIMITS = { entries: 20, fileBytes: 60 * 1024 * 1024, totalBytes: 80 * 1024 * 1024, nameBytes: 200 } as const;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

export function unzip(buf: Buffer): { files: Map<string, Buffer> } | { problem: string } {
  const bad = (problem: string) => ({ problem });
  if (buf.length < 22) return bad('That is not a zip file.');
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) return bad('That is not a zip file (no end record).');
  const count = buf.readUInt16LE(end + 10);
  const cdSize = buf.readUInt32LE(end + 12);
  const cdAt = buf.readUInt32LE(end + 16);
  if (buf.readUInt16LE(end + 8) !== count || buf.readUInt16LE(end + 4) !== 0) return bad('That zip is split or inconsistent.');
  if (count === 0 || count > ZIP_LIMITS.entries) return bad(`A hand-in holds 1 to ${ZIP_LIMITS.entries} files.`);
  if (cdAt + cdSize > end || cdAt > buf.length) return bad('That zip is damaged.');
  const files = new Map<string, Buffer>();
  let p = cdAt;
  let total = 0;
  let prevEnd = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > cdAt + cdSize || buf.readUInt32LE(p) !== 0x02014b50) return bad('That zip is damaged.');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    if (nlen === 0 || nlen > ZIP_LIMITS.nameBytes || p + 46 + nlen + elen + clen > cdAt + cdSize) return bad('That zip is damaged.');
    const name = buf.subarray(p + 46, p + 46 + nlen).toString('latin1');
    p += 46 + nlen + elen + clen;
    if (flags & 1) return bad('That zip is encrypted.');
    if (flags & 8) return bad('That zip leaves sizes to after the data, which a hand-in does not do.');
    if (csize === 0xffffffff || usize === 0xffffffff || off === 0xffffffff) return bad('That zip uses a format a hand-in does not use (zip64).');
    if (!NAME.test(name) || name.includes('..') || name.includes('//') || name.endsWith('/')) return bad(`A file name in that zip is not a plain name: ${JSON.stringify(name.slice(0, 40))}.`);
    if (files.has(name)) return bad(`The zip names ${name} twice.`);
    if (method !== 0 && method !== 8) return bad('That zip uses a way of packing a hand-in does not use.');
    if (usize > ZIP_LIMITS.fileBytes) return bad(`${name} is larger than a hand-in file may be.`);
    total += usize;
    if (total > ZIP_LIMITS.totalBytes) return bad('That zip holds more than a hand-in may.');
    if (off < prevEnd) return bad('That zip has files out of order or overlapping.');
    if (off + 30 > buf.length || buf.readUInt32LE(off) !== 0x04034b50) return bad('That zip is damaged.');
    const lflags = buf.readUInt16LE(off + 6);
    if (lflags & 9) return bad(lflags & 1 ? 'That zip is encrypted.' : 'That zip leaves sizes to after the data, which a hand-in does not do.');
    if (buf.readUInt16LE(off + 8) !== method || buf.readUInt32LE(off + 14) !== crc || buf.readUInt32LE(off + 18) !== csize || buf.readUInt32LE(off + 22) !== usize) return bad('That zip is inconsistent.');
    const lname = buf.readUInt16LE(off + 26);
    const lextra = buf.readUInt16LE(off + 28);
    const start = off + 30 + lname + lextra;
    if (buf.subarray(off + 30, off + 30 + lname).toString('latin1') !== name) return bad('That zip is inconsistent.');
    if (start + csize > cdAt || start + csize > buf.length) return bad('That zip is damaged.');
    prevEnd = start + csize;
    const raw = buf.subarray(start, start + csize);
    let data: Buffer;
    if (method === 0) { if (csize !== usize) return bad('That zip is inconsistent.'); data = raw; }
    else {
      try { data = inflateRawSync(raw, { maxOutputLength: usize + 1 }); } catch { return bad(`${name} could not be unpacked.`); }
    }
    if (data.length !== usize || crc32(data) !== crc) return bad(`${name} does not match its checksum.`);
    files.set(name, Buffer.from(data));
  }
  return { files };
}
