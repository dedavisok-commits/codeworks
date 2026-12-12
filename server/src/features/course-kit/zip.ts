import { crc32, deflateRawSync } from 'node:zlib';

/**
 * A small zip writer (Hand in): the files of a hand-in, deflated, in one buffer. No zip program or package is needed, and
 * the names are plain ASCII (the caller passes only names it made). Not zip64: the whole archive stays under 4 GB by the caller's limits.
 */
export interface ZipEntry { name: string; data: Buffer }

const DOS_TIME = (d: Date) => ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xffff;
const DOS_DATE = (d: Date) => ((((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff);

export function zipOf(entries: ZipEntry[], when = new Date()): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    if (!/^[A-Za-z0-9._/-]{1,200}$/.test(e.name) || e.name.includes('..') || e.name.startsWith('/')) throw new Error(`a hand-in file name is not plain: ${e.name.slice(0, 40)}`);
    const name = Buffer.from(e.name, 'ascii');
    const packed = deflateRawSync(e.data);
    const useDeflate = packed.length < e.data.length;
    const body = useDeflate ? packed : e.data;
    const crc = crc32(e.data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6); head.writeUInt16LE(useDeflate ? 8 : 0, 8);
    head.writeUInt16LE(DOS_TIME(when), 10); head.writeUInt16LE(DOS_DATE(when), 12); head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(body.length, 18); head.writeUInt32LE(e.data.length, 22); head.writeUInt16LE(name.length, 26); head.writeUInt16LE(0, 28);
    locals.push(head, name, body);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(0x031e, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8); cen.writeUInt16LE(useDeflate ? 8 : 0, 10);
    cen.writeUInt16LE(DOS_TIME(when), 12); cen.writeUInt16LE(DOS_DATE(when), 14); cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(body.length, 20); cen.writeUInt32LE(e.data.length, 24); cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(0o100644 * 0x10000 >>> 0, 38); cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += head.length + name.length + body.length;
  }
  const cdSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cdSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...central, end]);
}
