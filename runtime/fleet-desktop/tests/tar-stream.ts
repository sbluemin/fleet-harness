/**
 * Writes tar streams for tests, in the spellings Windows `tar.exe` (bsdtar) and GNU tar emit: a plain ustar name, a
 * ustar prefix, a pax `path`/`linkpath` record, and a GNU `././@LongLink` entry.
 */
export interface TarEntry {
  readonly name: string;
  readonly type?: "file" | "dir" | "symlink" | "link";
  readonly mode?: number;
  readonly data?: string | Buffer;
  readonly link?: string;
  /** How a name longer than 100 characters is spelled. */
  readonly long?: "prefix" | "pax" | "gnu";
}

const BLOCK = 512;
const pad = (data: Buffer): Buffer => Buffer.concat([data, Buffer.alloc((BLOCK - (data.length % BLOCK)) % BLOCK)]);

function header(fields: { name: string; mode: number; size: number; type: string; link?: string; prefix?: string; gnu?: boolean }): Buffer {
  const block = Buffer.alloc(BLOCK);
  const put = (value: string, offset: number, length: number) => { block.write(value.slice(0, length), offset, length, "utf8"); };
  const octal = (value: number, offset: number, length: number) => put(`${value.toString(8).padStart(length - 1, "0")}\0`, offset, length);
  put(fields.name, 0, 100);
  octal(fields.mode, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(fields.size, 124, 12);
  octal(0, 136, 12);
  put(fields.type, 156, 1);
  put(fields.link ?? "", 157, 100);
  if (fields.gnu) put("ustar  \0", 257, 8);
  else { put("ustar\0", 257, 6); put("00", 263, 2); }
  put(fields.prefix ?? "", 345, 155);
  block.fill(32, 148, 156);
  let sum = 0;
  for (const byte of block) sum += byte;
  put(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8);
  return block;
}

function paxRecords(records: Readonly<Record<string, string>>): Buffer {
  return Buffer.concat(Object.entries(records).map(([key, value]) => {
    const body = ` ${key}=${value}\n`;
    let length = Buffer.byteLength(body) + 1;
    while (Buffer.byteLength(`${length}${body}`) !== length) length = Buffer.byteLength(`${length}${body}`);
    return Buffer.from(`${length}${body}`);
  }));
}

const TYPES = { file: "0", dir: "5", symlink: "2", link: "1" } as const;

/** A complete stream, closed by two zero blocks and padded to bsdtar's 10240-byte record. */
export function tarStream(entries: readonly TarEntry[], options: { readonly globalPax?: boolean; readonly end?: boolean } = {}): Buffer {
  const parts: Buffer[] = [];
  if (options.globalPax) {
    const data = paxRecords({ comment: "ignored" });
    parts.push(header({ name: "pax_global_header", mode: 0o644, size: data.length, type: "g" }), pad(data));
  }
  for (const entry of entries) {
    const type = entry.type ?? "file";
    const data = type === "file" ? Buffer.from(entry.data ?? "") : Buffer.alloc(0);
    const mode = entry.mode ?? (type === "dir" ? 0o755 : 0o644);
    let name = entry.name;
    let prefix = "";
    if (name.length > 100) {
      if (entry.long === "prefix") {
        const cut = name.lastIndexOf("/", name.length - 1 - (name.endsWith("/") ? 1 : 0));
        prefix = name.slice(0, cut);
        name = name.slice(cut + 1);
        if (prefix.length > 155 || name.length > 100) throw new Error("name does not fit a ustar prefix");
      } else if (entry.long === "gnu") {
        const long = Buffer.from(`${name}\0`);
        parts.push(header({ name: "././@LongLink", mode: 0o644, size: long.length, type: "L", gnu: true }), pad(long));
        name = name.slice(0, 100);
      } else {
        const records = paxRecords({ path: name, ...(entry.link && entry.link.length > 100 ? { linkpath: entry.link } : {}) });
        parts.push(header({ name: "PaxHeader", mode: 0o644, size: records.length, type: "x" }), pad(records));
        name = name.slice(0, 100);
      }
    }
    parts.push(header({ name, mode, size: data.length, type: TYPES[type], link: entry.link, prefix }), pad(data));
  }
  if (options.end !== false) parts.push(Buffer.alloc(BLOCK * 2));
  const stream = Buffer.concat(parts);
  return options.end === false ? stream : Buffer.concat([stream, Buffer.alloc((10240 - (stream.length % 10240)) % 10240)]);
}
