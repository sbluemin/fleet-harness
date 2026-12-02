import fs from "node:fs";
import path from "node:path";

/**
 * Pure-TypeScript, read-only LevelDB + Snappy + Chromium DOMStorage reader.
 *
 * Reads a copied snapshot of Chromium's `<userData>/Local Storage/leveldb`
 * directory without opening the database for writing or loading native addons:
 * - Replays `CURRENT` -> `MANIFEST-*` `VersionEdit` records to identify the
 *   exact set of live `.ldb`/`.sst` SSTables and live `.log` WAL files.
 * - Decompresses Snappy SSTable blocks and parses prefix-compressed data blocks.
 * - Merges all entries by LevelDB sequence number (highest `seqno` wins) and
 *   honors `kTypeDeletion` tombstones.
 * - Decodes Chromium LocalStorage `META:<origin>` timestamps and
 *   `_<origin>\x00<encoding><key>` -> `<encoding><value>` records
 *   (`0x00` UTF-16LE, `0x01` Latin-1).
 */

export type LegacyLevelDbErrorCode =
  | "leveldb_io_error"
  | "leveldb_corrupt_manifest"
  | "leveldb_corrupt_log"
  | "leveldb_corrupt_sstable"
  | "leveldb_unsupported_compression"
  | "leveldb_snappy_error"
  | "leveldb_corrupt_batch";

export class LegacyLevelDbError extends Error {
  constructor(readonly code: LegacyLevelDbErrorCode, message?: string) {
    super(message ?? code);
    this.name = "LegacyLevelDbError";
  }
}

export interface ChromiumOriginStorage {
  readonly origin: string;
  /** Chromium `base::Time::ToInternalValue()` microseconds from `META:<origin>`, or `0n` if absent. */
  readonly lastModified: bigint;
  readonly entries: ReadonlyMap<string, string>;
}

const LOG_BLOCK_SIZE = 32_768;
const LOG_HEADER_SIZE = 7;
const LOG_RECYCLABLE_EXTRA = 4;
const SSTABLE_FOOTER_SIZE = 48;
const SSTABLE_MAGIC = Buffer.from([0x57, 0xfb, 0x80, 0x8b, 0x24, 0x75, 0x47, 0xdb]);
const MAX_SNAPPY_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;

const K_TYPE_DELETION = 0;
const K_TYPE_VALUE = 1;

const COMPRESSION_NONE = 0;
const COMPRESSION_SNAPPY = 1;

const DOM_FORMAT_UTF16LE = 0x00;
const DOM_FORMAT_LATIN1 = 0x01;

interface Cursor {
  pos: number;
}

function readVarint32(buf: Buffer, cursor: Cursor, errorCode: LegacyLevelDbErrorCode): number {
  let result = 0;
  let shift = 0;
  while (shift <= 28) {
    if (cursor.pos >= buf.length) throw new LegacyLevelDbError(errorCode, "truncated varint32");
    const byte = buf[cursor.pos++]!;
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return result >>> 0;
    shift += 7;
  }
  throw new LegacyLevelDbError(errorCode, "varint32 overflow");
}

function readVarint64(buf: Buffer, cursor: Cursor, errorCode: LegacyLevelDbErrorCode): bigint {
  let result = 0n;
  let shift = 0n;
  while (shift <= 63n) {
    if (cursor.pos >= buf.length) throw new LegacyLevelDbError(errorCode, "truncated varint64");
    const byte = buf[cursor.pos++]!;
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return result;
    shift += 7n;
  }
  throw new LegacyLevelDbError(errorCode, "varint64 overflow");
}

function readLengthPrefixedSlice(buf: Buffer, cursor: Cursor, errorCode: LegacyLevelDbErrorCode): Buffer {
  const len = readVarint32(buf, cursor, errorCode);
  if (cursor.pos + len > buf.length) {
    throw new LegacyLevelDbError(errorCode, "truncated length-prefixed slice");
  }
  const slice = buf.subarray(cursor.pos, cursor.pos + len);
  cursor.pos += len;
  return slice;
}

/** Standard Snappy block decompressor (spec frozen since 2011). */
export function uncompressSnappy(src: Buffer): Buffer {
  const cursor: Cursor = { pos: 0 };
  const uncompressedLength = readVarint32(src, cursor, "leveldb_snappy_error");
  if (uncompressedLength > MAX_SNAPPY_UNCOMPRESSED_BYTES) {
    throw new LegacyLevelDbError("leveldb_snappy_error", "uncompressed length exceeds limit");
  }
  const dst = Buffer.allocUnsafe(uncompressedLength);
  let dstPos = 0;

  while (cursor.pos < src.length) {
    const tag = src[cursor.pos++]!;
    const tagType = tag & 0x03;

    if (tagType === 0) {
      const lenBits = tag >>> 2;
      let length: number;
      if (lenBits < 60) {
        length = lenBits + 1;
      } else {
        const extraBytes = lenBits - 59;
        if (cursor.pos + extraBytes > src.length) {
          throw new LegacyLevelDbError("leveldb_snappy_error", "truncated literal length");
        }
        let val = 0;
        for (let i = 0; i < extraBytes; i += 1) {
          val |= src[cursor.pos++]! << (i * 8);
        }
        length = (val >>> 0) + 1;
      }
      if (cursor.pos + length > src.length || dstPos + length > uncompressedLength) {
        throw new LegacyLevelDbError("leveldb_snappy_error", "literal out of bounds");
      }
      src.copy(dst, dstPos, cursor.pos, cursor.pos + length);
      cursor.pos += length;
      dstPos += length;
      continue;
    }

    let length: number;
    let offset: number;
    if (tagType === 1) {
      if (cursor.pos >= src.length) throw new LegacyLevelDbError("leveldb_snappy_error", "truncated copy1");
      length = ((tag >>> 2) & 0x07) + 4;
      offset = ((tag & 0xe0) << 3) | src[cursor.pos++]!;
    } else if (tagType === 2) {
      if (cursor.pos + 2 > src.length) throw new LegacyLevelDbError("leveldb_snappy_error", "truncated copy2");
      length = (tag >>> 2) + 1;
      offset = src[cursor.pos]! | (src[cursor.pos + 1]! << 8);
      cursor.pos += 2;
    } else {
      if (cursor.pos + 4 > src.length) throw new LegacyLevelDbError("leveldb_snappy_error", "truncated copy4");
      length = (tag >>> 2) + 1;
      offset = (
        src[cursor.pos]!
        | (src[cursor.pos + 1]! << 8)
        | (src[cursor.pos + 2]! << 16)
        | (src[cursor.pos + 3]! << 24)
      ) >>> 0;
      cursor.pos += 4;
    }

    if (offset === 0 || offset > dstPos || dstPos + length > uncompressedLength) {
      throw new LegacyLevelDbError("leveldb_snappy_error", "copy out of bounds");
    }
    if (offset >= length) {
      dst.copy(dst, dstPos, dstPos - offset, dstPos - offset + length);
      dstPos += length;
    } else {
      // Overlapping run-length copy must advance byte-by-byte.
      for (let i = 0; i < length; i += 1) {
        dst[dstPos] = dst[dstPos - offset]!;
        dstPos += 1;
      }
    }
  }

  if (dstPos !== uncompressedLength) {
    throw new LegacyLevelDbError("leveldb_snappy_error", "uncompressed length mismatch");
  }
  return dst;
}

/** Reads logical records from a LevelDB `.log` or `MANIFEST-*` file. */
export function readLevelDbLogRecords(buf: Buffer, errorCode: LegacyLevelDbErrorCode): Buffer[] {
  const records: Buffer[] = [];
  let offset = 0;
  let inFragment = false;
  let fragments: Buffer[] = [];

  while (offset < buf.length) {
    const blockRemaining = LOG_BLOCK_SIZE - (offset % LOG_BLOCK_SIZE);
    if (blockRemaining < LOG_HEADER_SIZE) {
      offset += blockRemaining;
      continue;
    }
    if (offset + LOG_HEADER_SIZE > buf.length) {
      // Truncated tail at EOF (e.g. incomplete trailing write).
      break;
    }

    const checksum = buf.readUInt32LE(offset);
    const length = buf.readUInt16LE(offset + 4);
    const rawType = buf[offset + 6]!;

    if (checksum === 0 && length === 0 && rawType === 0) {
      // Preallocated zero-filled tail in current 32 KiB block.
      offset += blockRemaining;
      continue;
    }

    let headerSize = LOG_HEADER_SIZE;
    let normType = rawType;
    if (rawType >= 5 && rawType <= 8) {
      headerSize = LOG_HEADER_SIZE + LOG_RECYCLABLE_EXTRA;
      normType = rawType - 4;
    }
    if (normType < 1 || normType > 4) {
      throw new LegacyLevelDbError(errorCode, `invalid log record type ${rawType}`);
    }
    if (headerSize + length > blockRemaining || offset + headerSize + length > buf.length) {
      throw new LegacyLevelDbError(errorCode, "log record exceeds block or file bounds");
    }

    const payload = buf.subarray(offset + headerSize, offset + headerSize + length);
    offset += headerSize + length;

    if (normType === 1) {
      fragments = [];
      inFragment = false;
      records.push(payload);
    } else if (normType === 2) {
      fragments = [payload];
      inFragment = true;
    } else if (normType === 3) {
      if (inFragment) fragments.push(payload);
    } else if (normType === 4) {
      if (inFragment) {
        fragments.push(payload);
        records.push(Buffer.concat(fragments));
        fragments = [];
        inFragment = false;
      }
    }
  }

  return records;
}

interface ManifestState {
  readonly liveTableNumbers: ReadonlySet<bigint>;
  readonly logNumber: bigint;
  readonly prevLogNumber: bigint;
}

function parseManifest(manifestBytes: Buffer): ManifestState {
  const records = readLevelDbLogRecords(manifestBytes, "leveldb_corrupt_manifest");
  // Track per-(level, fileNumber) so trivial moves that emit delete+add in the
  // same VersionEdit are order-independent.
  const liveLevelFiles = new Set<string>();
  let logNumber = 0n;
  let prevLogNumber = 0n;

  for (const record of records) {
    const cursor: Cursor = { pos: 0 };
    while (cursor.pos < record.length) {
      const tag = readVarint32(record, cursor, "leveldb_corrupt_manifest");
      switch (tag) {
        case 1: // kComparator
          readLengthPrefixedSlice(record, cursor, "leveldb_corrupt_manifest");
          break;
        case 2: // kLogNumber
          logNumber = readVarint64(record, cursor, "leveldb_corrupt_manifest");
          break;
        case 3: // kNextFileNumber
          readVarint64(record, cursor, "leveldb_corrupt_manifest");
          break;
        case 4: // kLastSequence
          readVarint64(record, cursor, "leveldb_corrupt_manifest");
          break;
        case 5: // kCompactPointer
          readVarint32(record, cursor, "leveldb_corrupt_manifest");
          readLengthPrefixedSlice(record, cursor, "leveldb_corrupt_manifest");
          break;
        case 6: { // kDeletedFile
          const level = readVarint32(record, cursor, "leveldb_corrupt_manifest");
          const fileNum = readVarint64(record, cursor, "leveldb_corrupt_manifest");
          liveLevelFiles.delete(`${level}:${fileNum}`);
          break;
        }
        case 7: { // kNewFile
          const level = readVarint32(record, cursor, "leveldb_corrupt_manifest");
          const fileNum = readVarint64(record, cursor, "leveldb_corrupt_manifest");
          readVarint64(record, cursor, "leveldb_corrupt_manifest"); // fileSize
          readLengthPrefixedSlice(record, cursor, "leveldb_corrupt_manifest"); // smallest
          readLengthPrefixedSlice(record, cursor, "leveldb_corrupt_manifest"); // largest
          liveLevelFiles.add(`${level}:${fileNum}`);
          break;
        }
        case 9: // kPrevLogNumber
          prevLogNumber = readVarint64(record, cursor, "leveldb_corrupt_manifest");
          break;
        default:
          throw new LegacyLevelDbError("leveldb_corrupt_manifest", `unknown VersionEdit tag ${tag}`);
      }
    }
  }

  const liveTableNumbers = new Set<bigint>();
  for (const entry of liveLevelFiles) {
    const colon = entry.indexOf(":");
    if (colon !== -1) liveTableNumbers.add(BigInt(entry.slice(colon + 1)));
  }
  return { liveTableNumbers, logNumber, prevLogNumber };
}

interface BlockHandle {
  readonly offset: number;
  readonly size: number;
}

function readBlockHandle(buf: Buffer, cursor: Cursor): BlockHandle {
  const offset = readVarint64(buf, cursor, "leveldb_corrupt_sstable");
  const size = readVarint64(buf, cursor, "leveldb_corrupt_sstable");
  if (offset > BigInt(Number.MAX_SAFE_INTEGER) || size > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new LegacyLevelDbError("leveldb_corrupt_sstable", "block handle overflow");
  }
  return { offset: Number(offset), size: Number(size) };
}

function readTableBlock(table: Buffer, handle: BlockHandle): Buffer {
  // Block is followed by 1-byte compression type + 4-byte CRC32C trailer.
  if (handle.offset < 0 || handle.size < 0 || handle.offset + handle.size + 5 > table.length) {
    throw new LegacyLevelDbError("leveldb_corrupt_sstable", "block handle out of range");
  }
  const raw = table.subarray(handle.offset, handle.offset + handle.size);
  const compressionType = table[handle.offset + handle.size]!;
  if (compressionType === COMPRESSION_NONE) return raw;
  if (compressionType === COMPRESSION_SNAPPY) return uncompressSnappy(raw);
  throw new LegacyLevelDbError("leveldb_unsupported_compression", `unsupported block compression ${compressionType}`);
}

function iteratePrefixBlock(block: Buffer, onEntry: (key: Buffer, value: Buffer) => void): void {
  if (block.length < 4) throw new LegacyLevelDbError("leveldb_corrupt_sstable", "block too small");
  const numRestarts = block.readUInt32LE(block.length - 4);
  const restartsBytes = (numRestarts + 1) * 4;
  if (restartsBytes > block.length) {
    throw new LegacyLevelDbError("leveldb_corrupt_sstable", "invalid restart count");
  }
  const limit = block.length - restartsBytes;
  const cursor: Cursor = { pos: 0 };
  let prevKey: Buffer = Buffer.alloc(0);

  while (cursor.pos < limit) {
    const shared = readVarint32(block, cursor, "leveldb_corrupt_sstable");
    const nonShared = readVarint32(block, cursor, "leveldb_corrupt_sstable");
    const valueLen = readVarint32(block, cursor, "leveldb_corrupt_sstable");
    if (shared > prevKey.length || cursor.pos + nonShared + valueLen > limit) {
      throw new LegacyLevelDbError("leveldb_corrupt_sstable", "entry out of block bounds");
    }
    const delta = block.subarray(cursor.pos, cursor.pos + nonShared);
    cursor.pos += nonShared;
    const value = block.subarray(cursor.pos, cursor.pos + valueLen);
    cursor.pos += valueLen;

    const fullKey = shared === 0
      ? Buffer.from(delta)
      : Buffer.concat([prevKey.subarray(0, shared), delta]);
    prevKey = fullKey;
    onEntry(fullKey, value);
  }
}

interface MergedRecord {
  readonly seqno: bigint;
  readonly deleted: boolean;
  readonly rawKey: Buffer;
  readonly value: Buffer | null;
}

function applyEntry(
  merged: Map<string, MergedRecord>,
  rawKey: Buffer,
  seqno: bigint,
  deleted: boolean,
  value: Buffer | null,
): void {
  const mapKey = rawKey.toString("latin1");
  const existing = merged.get(mapKey);
  if (existing !== undefined && existing.seqno >= seqno) return;
  merged.set(mapKey, { seqno, deleted, rawKey, value });
}

function readSstableInto(tableBytes: Buffer, merged: Map<string, MergedRecord>): void {
  if (tableBytes.length < SSTABLE_FOOTER_SIZE) {
    throw new LegacyLevelDbError("leveldb_corrupt_sstable", "table smaller than footer");
  }
  const footerStart = tableBytes.length - SSTABLE_FOOTER_SIZE;
  const magic = tableBytes.subarray(tableBytes.length - 8);
  if (!magic.equals(SSTABLE_MAGIC)) {
    throw new LegacyLevelDbError("leveldb_corrupt_sstable", "invalid sstable magic");
  }
  const footerCursor: Cursor = { pos: footerStart };
  readBlockHandle(tableBytes, footerCursor); // metaindexHandle
  const indexHandle = readBlockHandle(tableBytes, footerCursor);
  const indexBlock = readTableBlock(tableBytes, indexHandle);

  const dataHandles: BlockHandle[] = [];
  iteratePrefixBlock(indexBlock, (_indexKey, encodedHandle) => {
    const handleCursor: Cursor = { pos: 0 };
    dataHandles.push(readBlockHandle(encodedHandle, handleCursor));
  });

  for (const dataHandle of dataHandles) {
    const dataBlock = readTableBlock(tableBytes, dataHandle);
    iteratePrefixBlock(dataBlock, (internalKey, value) => {
      if (internalKey.length < 8) {
        throw new LegacyLevelDbError("leveldb_corrupt_sstable", "internal key shorter than 8 bytes");
      }
      const userKey = internalKey.subarray(0, internalKey.length - 8);
      const trailer = internalKey.readBigUInt64LE(internalKey.length - 8);
      const valueType = Number(trailer & 0xffn);
      const seqno = trailer >> 8n;
      if (valueType === K_TYPE_VALUE) {
        applyEntry(merged, userKey, seqno, false, Buffer.from(value));
      } else if (valueType === K_TYPE_DELETION) {
        applyEntry(merged, userKey, seqno, true, null);
      } else {
        throw new LegacyLevelDbError("leveldb_corrupt_sstable", `unknown internal value type ${valueType}`);
      }
    });
  }
}

function readWalInto(walBytes: Buffer, merged: Map<string, MergedRecord>): void {
  const records = readLevelDbLogRecords(walBytes, "leveldb_corrupt_log");
  for (const record of records) {
    if (record.length < 12) {
      throw new LegacyLevelDbError("leveldb_corrupt_batch", "write batch shorter than 12 bytes");
    }
    const baseSeq = record.readBigUInt64LE(0);
    const count = record.readUInt32LE(8);
    const cursor: Cursor = { pos: 12 };
    for (let i = 0; i < count; i += 1) {
      if (cursor.pos >= record.length) {
        throw new LegacyLevelDbError("leveldb_corrupt_batch", "truncated write batch entry");
      }
      const kind = record[cursor.pos++]!;
      const seqno = baseSeq + BigInt(i);
      if (kind === K_TYPE_VALUE) {
        const key = readLengthPrefixedSlice(record, cursor, "leveldb_corrupt_batch");
        const value = readLengthPrefixedSlice(record, cursor, "leveldb_corrupt_batch");
        applyEntry(merged, Buffer.from(key), seqno, false, Buffer.from(value));
      } else if (kind === K_TYPE_DELETION) {
        const key = readLengthPrefixedSlice(record, cursor, "leveldb_corrupt_batch");
        applyEntry(merged, Buffer.from(key), seqno, true, null);
      } else {
        throw new LegacyLevelDbError("leveldb_corrupt_batch", `unknown write batch entry kind ${kind}`);
      }
    }
  }
}

/**
 * Decodes Chromium's 1-byte format-prefixed DOMStorage string:
 * - `0x00` + raw UTF-16LE code units
 * - `0x01` + raw Latin-1 (ISO-8859-1) bytes
 */
export function decodeChromiumDomString(buf: Buffer): string | null {
  if (buf.length === 0) return "";
  const format = buf[0]!;
  const payload = buf.subarray(1);
  if (format === DOM_FORMAT_UTF16LE) {
    if (payload.length % 2 !== 0) return null;
    return payload.toString("utf16le");
  }
  if (format === DOM_FORMAT_LATIN1) {
    return payload.toString("latin1");
  }
  return null;
}

/** Extracts protobuf field 1 (`last_modified`) from Chromium's `LocalStorageAreaWriteMetaData`. */
export function parseChromiumMetaLastModified(buf: Buffer): bigint {
  const cursor: Cursor = { pos: 0 };
  let lastModified = 0n;
  try {
    while (cursor.pos < buf.length) {
      const key = readVarint64(buf, cursor, "leveldb_corrupt_sstable");
      const fieldNumber = Number(key >> 3n);
      const wireType = Number(key & 0x7n);
      if (wireType === 0) {
        const value = readVarint64(buf, cursor, "leveldb_corrupt_sstable");
        if (fieldNumber === 1) lastModified = value;
      } else if (wireType === 1) {
        if (cursor.pos + 8 > buf.length) break;
        cursor.pos += 8;
      } else if (wireType === 2) {
        const len = readVarint32(buf, cursor, "leveldb_corrupt_sstable");
        if (cursor.pos + len > buf.length) break;
        cursor.pos += len;
      } else if (wireType === 5) {
        if (cursor.pos + 4 > buf.length) break;
        cursor.pos += 4;
      } else {
        break;
      }
    }
  } catch {
    return lastModified;
  }
  return lastModified;
}

function parseLevelDbFileNumber(fileName: string, extensions: readonly string[]): bigint | null {
  for (const ext of extensions) {
    if (!fileName.endsWith(ext)) continue;
    const stem = fileName.slice(0, -ext.length);
    if (/^\d+$/u.test(stem)) return BigInt(stem);
  }
  return null;
}

/**
 * Reads all live key/value records from a copied LevelDB directory and groups
 * Chromium LocalStorage entries by origin along with `META:` timestamps.
 */
export function readChromiumLocalStorageDirectory(levelDbDir: string): ReadonlyMap<string, ChromiumOriginStorage> {
  let fileNames: string[];
  try {
    fileNames = fs.readdirSync(levelDbDir);
  } catch {
    throw new LegacyLevelDbError("leveldb_io_error", "unable to list leveldb directory");
  }

  const currentPath = path.join(levelDbDir, "CURRENT");
  if (!fs.existsSync(currentPath)) {
    return new Map();
  }

  let manifestName: string;
  try {
    manifestName = fs.readFileSync(currentPath, "utf8").trim();
  } catch {
    throw new LegacyLevelDbError("leveldb_io_error", "unable to read CURRENT");
  }
  if (!/^MANIFEST-\d+$/u.test(manifestName)) {
    throw new LegacyLevelDbError("leveldb_corrupt_manifest", "invalid CURRENT pointer");
  }

  let manifestBytes: Buffer;
  try {
    manifestBytes = fs.readFileSync(path.join(levelDbDir, manifestName));
  } catch {
    throw new LegacyLevelDbError("leveldb_corrupt_manifest", "missing active MANIFEST file");
  }

  const manifest = parseManifest(manifestBytes);
  const merged = new Map<string, MergedRecord>();

  // 1. Read every live SSTable (.ldb / .sst) referenced by MANIFEST.
  const tableFilesByNum = new Map<bigint, string>();
  const liveWalFiles: { readonly num: bigint; readonly name: string }[] = [];
  for (const name of fileNames) {
    const tableNum = parseLevelDbFileNumber(name, [".ldb", ".sst"]);
    if (tableNum !== null && manifest.liveTableNumbers.has(tableNum)) {
      tableFilesByNum.set(tableNum, name);
      continue;
    }
    const logNum = parseLevelDbFileNumber(name, [".log"]);
    if (logNum !== null && (logNum >= manifest.logNumber || (manifest.prevLogNumber > 0n && logNum === manifest.prevLogNumber))) {
      liveWalFiles.push({ num: logNum, name });
    }
  }

  for (const tableNum of manifest.liveTableNumbers) {
    const fileName = tableFilesByNum.get(tableNum);
    if (!fileName) {
      throw new LegacyLevelDbError("leveldb_corrupt_sstable", `missing live sstable ${tableNum}`);
    }
    let tableBytes: Buffer;
    try {
      tableBytes = fs.readFileSync(path.join(levelDbDir, fileName));
    } catch {
      throw new LegacyLevelDbError("leveldb_io_error", `unable to read sstable ${fileName}`);
    }
    readSstableInto(tableBytes, merged);
  }

  // 2. Read live WAL (.log) files in file-number order.
  liveWalFiles.sort((a, b) => (a.num < b.num ? -1 : a.num > b.num ? 1 : 0));
  for (const wal of liveWalFiles) {
    let walBytes: Buffer;
    try {
      walBytes = fs.readFileSync(path.join(levelDbDir, wal.name));
    } catch {
      throw new LegacyLevelDbError("leveldb_io_error", `unable to read wal ${wal.name}`);
    }
    readWalInto(walBytes, merged);
  }

  // 3. Reconstruct per-origin maps + META lastModified timestamps.
  const metaTimestamps = new Map<string, bigint>();
  const originEntries = new Map<string, Map<string, string>>();

  for (const record of merged.values()) {
    if (record.deleted || record.value === null) continue;
    const rawKey = record.rawKey;

    if (rawKey.length > 5 && rawKey.subarray(0, 5).toString("latin1") === "META:") {
      const origin = rawKey.subarray(5).toString("latin1");
      metaTimestamps.set(origin, parseChromiumMetaLastModified(record.value));
      continue;
    }

    if (rawKey.length < 3 || rawKey[0] !== 0x5f) continue; // '_'
    const sep = rawKey.indexOf(0x00, 1);
    if (sep <= 1) continue;
    const origin = rawKey.subarray(1, sep).toString("latin1");
    const decodedKey = decodeChromiumDomString(rawKey.subarray(sep + 1));
    const decodedValue = decodeChromiumDomString(record.value);
    if (decodedKey === null || decodedValue === null) continue;

    let map = originEntries.get(origin);
    if (!map) {
      map = new Map<string, string>();
      originEntries.set(origin, map);
    }
    map.set(decodedKey, decodedValue);
  }

  const result = new Map<string, ChromiumOriginStorage>();
  for (const [origin, entries] of originEntries) {
    result.set(origin, {
      origin,
      lastModified: metaTimestamps.get(origin) ?? 0n,
      entries,
    });
  }
  return result;
}
