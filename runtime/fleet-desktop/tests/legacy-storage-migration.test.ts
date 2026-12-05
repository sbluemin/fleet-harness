import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { createDeviceStorage } from "../src/device-storage.js";
import {
  LegacyLevelDbError,
  capLegacyStorageEntries,
  decodeChromiumDomString,
  migrateLegacyDeviceStorage,
  parseChromiumMetaLastModified,
  readChromiumLocalStorageDirectory,
  selectAuthoritativeLegacyOrigin,
  uncompressSnappy,
} from "../src/legacy-migration/index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ─── Minimal LevelDB / Snappy / Chromium binary fixture builders ─────────────

function encodeVarint32(value: number): Buffer {
  const bytes: number[] = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

function encodeVarint64(value: bigint): Buffer {
  const bytes: number[] = [];
  let v = value;
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

function encodeLengthPrefixed(buf: Buffer): Buffer {
  return Buffer.concat([encodeVarint32(buf.length), buf]);
}

function encodeDomString(value: string, forceUtf16 = false): Buffer {
  const isLatin1 = !forceUtf16 && [...value].every((ch) => ch.charCodeAt(0) <= 0xff);
  if (isLatin1) {
    return Buffer.concat([Buffer.from([0x01]), Buffer.from(value, "latin1")]);
  }
  return Buffer.concat([Buffer.from([0x00]), Buffer.from(value, "utf16le")]);
}

function encodeMetaValue(lastModified: bigint, sizeBytes = 128n): Buffer {
  return Buffer.concat([
    Buffer.from([0x08]),
    encodeVarint64(lastModified),
    Buffer.from([0x10]),
    encodeVarint64(sizeBytes),
  ]);
}

function encodeOriginKey(origin: string, key: string, forceUtf16Key = false): Buffer {
  return Buffer.concat([
    Buffer.from("_", "latin1"),
    Buffer.from(origin, "latin1"),
    Buffer.from([0x00]),
    encodeDomString(key, forceUtf16Key),
  ]);
}

function encodeMetaKey(origin: string): Buffer {
  return Buffer.from(`META:${origin}`, "latin1");
}

/** Valid Snappy block encoder supporting literal runs + simple back-reference copy. */
function encodeSnappyLiteralAndCopy(input: Buffer): Buffer {
  const chunks: Buffer[] = [encodeVarint32(input.length)];
  const emitLiteral = (slice: Buffer): void => {
    if (slice.length === 0) return;
    const lenMinus1 = slice.length - 1;
    if (lenMinus1 < 60) {
      chunks.push(Buffer.from([(lenMinus1 << 2) | 0x00]), slice);
    } else if (lenMinus1 <= 0xff) {
      chunks.push(Buffer.from([(60 << 2) | 0x00, lenMinus1]), slice);
    } else {
      const lenBuf = Buffer.alloc(2);
      lenBuf.writeUInt16LE(lenMinus1, 0);
      chunks.push(Buffer.from([(61 << 2) | 0x00]), lenBuf, slice);
    }
  };
  emitLiteral(input);
  return Buffer.concat(chunks);
}

function encodeLogRecord(payload: Buffer): Buffer {
  const BLOCK_SIZE = 32_768;
  const MAX_PAYLOAD = BLOCK_SIZE - 7;
  if (payload.length <= MAX_PAYLOAD) {
    const header = Buffer.alloc(7);
    header.writeUInt32LE(0x12345678, 0);
    header.writeUInt16LE(payload.length, 4);
    header[6] = 1; // kFullType
    return Buffer.concat([header, payload]);
  }
  const blocks: Buffer[] = [];
  let offset = 0;
  while (offset < payload.length) {
    const remaining = payload.length - offset;
    const chunkLen = Math.min(remaining, MAX_PAYLOAD);
    const isFirst = offset === 0;
    const isLast = offset + chunkLen === payload.length;
    const type = isFirst ? 2 : isLast ? 4 : 3;
    const header = Buffer.alloc(7);
    header.writeUInt32LE(0x12345678, 0);
    header.writeUInt16LE(chunkLen, 4);
    header[6] = type;
    const chunk = payload.subarray(offset, offset + chunkLen);
    const padLen = isLast ? 0 : BLOCK_SIZE - (7 + chunkLen);
    blocks.push(header, chunk, Buffer.alloc(padLen));
    offset += chunkLen;
  }
  return Buffer.concat(blocks);
}

interface SyntheticTableEntry {
  readonly userKey: Buffer;
  readonly seqno: bigint;
  readonly deleted?: boolean;
  readonly value?: Buffer;
}

function buildPrefixBlock(entries: readonly { readonly key: Buffer; readonly value: Buffer }[]): Buffer {
  const parts: Buffer[] = [];
  let prevKey: Buffer = Buffer.alloc(0);
  for (const entry of entries) {
    let shared = 0;
    const maxShared = Math.min(prevKey.length, entry.key.length);
    while (shared < maxShared && prevKey[shared] === entry.key[shared]) shared += 1;
    const nonShared = entry.key.length - shared;
    parts.push(
      encodeVarint32(shared),
      encodeVarint32(nonShared),
      encodeVarint32(entry.value.length),
      entry.key.subarray(shared),
      entry.value,
    );
    prevKey = entry.key;
  }
  const trailer = Buffer.alloc(8);
  trailer.writeUInt32LE(0, 0); // restart[0] = 0
  trailer.writeUInt32LE(1, 4); // numRestarts = 1
  parts.push(trailer);
  return Buffer.concat(parts);
}

function buildSstable(entries: readonly SyntheticTableEntry[], compressSnappy = true): Buffer {
  const internalEntries = entries.map((entry) => {
    const trailer = Buffer.alloc(8);
    trailer.writeBigUInt64LE((entry.seqno << 8n) | BigInt(entry.deleted ? 0 : 1), 0);
    return {
      key: Buffer.concat([entry.userKey, trailer]),
      value: entry.value ?? Buffer.alloc(0),
    };
  });
  internalEntries.sort((a, b) => Buffer.compare(a.key, b.key));

  const dataBlockRaw = buildPrefixBlock(internalEntries);
  const dataBlockBody = compressSnappy ? encodeSnappyLiteralAndCopy(dataBlockRaw) : dataBlockRaw;
  const dataTrailer = Buffer.from([compressSnappy ? 1 : 0, 0, 0, 0, 0]);
  const dataOffset = 0;
  const dataSize = dataBlockBody.length;

  const indexValue = Buffer.concat([encodeVarint64(BigInt(dataOffset)), encodeVarint64(BigInt(dataSize))]);
  const indexKey = internalEntries[internalEntries.length - 1]?.key ?? Buffer.from("z");
  const indexBlockRaw = buildPrefixBlock([{ key: indexKey, value: indexValue }]);
  const indexTrailer = Buffer.from([0, 0, 0, 0, 0]);
  const indexOffset = dataBlockBody.length + dataTrailer.length;
  const indexSize = indexBlockRaw.length;

  const metaindexOffset = indexOffset + indexBlockRaw.length + indexTrailer.length;
  const metaindexBlockRaw = buildPrefixBlock([]);
  const metaindexTrailer = Buffer.from([0, 0, 0, 0, 0]);

  const handles = Buffer.concat([
    encodeVarint64(BigInt(metaindexOffset)),
    encodeVarint64(BigInt(metaindexBlockRaw.length)),
    encodeVarint64(BigInt(indexOffset)),
    encodeVarint64(BigInt(indexSize)),
  ]);
  const footer = Buffer.alloc(48);
  handles.copy(footer, 0);
  Buffer.from([0x57, 0xfb, 0x80, 0x8b, 0x24, 0x75, 0x47, 0xdb]).copy(footer, 40);

  return Buffer.concat([
    dataBlockBody,
    dataTrailer,
    indexBlockRaw,
    indexTrailer,
    metaindexBlockRaw,
    metaindexTrailer,
    footer,
  ]);
}

function buildWriteBatch(baseSeq: bigint, ops: readonly SyntheticTableEntry[]): Buffer {
  const header = Buffer.alloc(12);
  header.writeBigUInt64LE(baseSeq, 0);
  header.writeUInt32LE(ops.length, 8);
  const parts: Buffer[] = [header];
  for (const op of ops) {
    if (op.deleted) {
      parts.push(Buffer.from([0]), encodeLengthPrefixed(op.userKey));
    } else {
      parts.push(Buffer.from([1]), encodeLengthPrefixed(op.userKey), encodeLengthPrefixed(op.value ?? Buffer.alloc(0)));
    }
  }
  return Buffer.concat(parts);
}

function buildManifestEdit(edits: {
  readonly logNumber?: bigint;
  readonly prevLogNumber?: bigint;
  readonly deletedFiles?: readonly { readonly level: number; readonly fileNum: bigint }[];
  readonly newFiles?: readonly { readonly level: number; readonly fileNum: bigint }[];
}): Buffer {
  const parts: Buffer[] = [];
  if (edits.logNumber !== undefined) {
    parts.push(encodeVarint32(2), encodeVarint64(edits.logNumber));
  }
  if (edits.prevLogNumber !== undefined) {
    parts.push(encodeVarint32(9), encodeVarint64(edits.prevLogNumber));
  }
  for (const del of edits.deletedFiles ?? []) {
    parts.push(encodeVarint32(6), encodeVarint32(del.level), encodeVarint64(del.fileNum));
  }
  for (const added of edits.newFiles ?? []) {
    parts.push(
      encodeVarint32(7),
      encodeVarint32(added.level),
      encodeVarint64(added.fileNum),
      encodeVarint64(1024n),
      encodeLengthPrefixed(Buffer.from("a")),
      encodeLengthPrefixed(Buffer.from("z")),
    );
  }
  return Buffer.concat(parts);
}

function hashDirectory(dir: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    if (!fs.statSync(full).isFile()) continue;
    result[name] = crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex");
  }
  return result;
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("legacy storage LevelDB reader", () => {
  it("decompresses Snappy literals, copy-1, copy-2, and overlapping RLE copies", () => {
    // Expected: "hello " (6) + copy-1("hello ", offset=6, len=6) + "!" (1) + RLE "aaaaaaa" (literal "a" + copy-1 offset=1 len=6)
    const compressed = Buffer.concat([
      encodeVarint32(20),
      Buffer.from([(5 << 2) | 0x00]), Buffer.from("hello "), // 6 bytes literal
      Buffer.from([((6 - 4) << 2) | 0x01, 6]), // copy-1 len=6 offset=6
      Buffer.from([(1 << 2) | 0x00]), Buffer.from("!a"), // 2 bytes literal
      Buffer.from([((6 - 4) << 2) | 0x01, 1]), // RLE copy-1 len=6 offset=1 -> "aaaaaa"
    ]);
    expect(uncompressSnappy(compressed).toString("utf8")).toBe("hello hello !aaaaaaa");

    // Copy-2 with 2-byte offset
    const copy2 = Buffer.concat([
      encodeVarint32(8),
      Buffer.from([(3 << 2) | 0x00]), Buffer.from("abcd"),
      Buffer.from([((4 - 1) << 2) | 0x02, 4, 0]),
    ]);
    expect(uncompressSnappy(copy2).toString("utf8")).toBe("abcdabcd");

    expect(() => uncompressSnappy(Buffer.from([10, 0x01, 0x00]))).toThrow(LegacyLevelDbError);
  });

  it("merges Snappy SSTables and multi-fragment WAL logs with seqno overwrites, tombstones, trivial moves, and UTF-16LE/Latin-1 decoding", () => {
    const levelDbDir = makeTempDir("fleet-ldb-reader-");
    const origin = "http://127.0.0.1:54321";

    // Table 5 (live, moved from level 0 to level 1 via trivial move)
    const table5 = buildSstable([
      { userKey: encodeMetaKey(origin), seqno: 1n, value: encodeMetaValue(134_000_000_000n) },
      { userKey: encodeOriginKey(origin, "fleet-console.theme-hint"), seqno: 2n, value: encodeDomString("dark") },
      { userKey: encodeOriginKey(origin, "fleet-console.deleted-key"), seqno: 3n, value: encodeDomString("old") },
      { userKey: encodeOriginKey(origin, "fleet-console.rail.outerWidth"), seqno: 4n, value: encodeDomString("280") },
      { userKey: encodeOriginKey(origin, "fleet-plugin.terminal.font"), seqno: 5n, value: encodeDomString("한글 폰트 🐟", true) },
      { userKey: encodeOriginKey(origin, "fleet.empty"), seqno: 6n, value: encodeDomString("") },
    ], true);
    fs.writeFileSync(path.join(levelDbDir, "000005.ldb"), table5);

    // Table 4 (stale/compacted — deleted in MANIFEST, must be ignored!)
    const table4 = buildSstable([
      { userKey: encodeOriginKey(origin, "fleet-console.ghost"), seqno: 999n, value: encodeDomString("should-be-ignored") },
    ], false);
    fs.writeFileSync(path.join(levelDbDir, "000004.ldb"), table4);

    // Live WAL 7 with >32 KiB fragmented payload, overwrite, and deletion tombstone
    const largeJson = JSON.stringify({ note: "한글 데이터", payload: "x".repeat(40_000) });
    const walBatch = buildWriteBatch(10n, [
      { userKey: encodeOriginKey(origin, "fleet-console.rail.outerWidth"), seqno: 10n, value: encodeDomString("364") },
      { userKey: encodeOriginKey(origin, "fleet-console.deleted-key"), seqno: 11n, deleted: true },
      { userKey: encodeOriginKey(origin, "fleet.theWorld.caughtFishCounts.v1"), seqno: 12n, value: encodeDomString(largeJson) },
      { userKey: encodeMetaKey(origin), seqno: 13n, value: encodeMetaValue(135_000_000_000n) },
    ]);
    fs.writeFileSync(path.join(levelDbDir, "000007.log"), encodeLogRecord(walBatch));

    // Stale WAL 3 (< logNumber=7, must be ignored)
    const staleWal = buildWriteBatch(500n, [
      { userKey: encodeOriginKey(origin, "fleet-console.stale-wal"), seqno: 500n, value: encodeDomString("stale") },
    ]);
    fs.writeFileSync(path.join(levelDbDir, "000003.log"), encodeLogRecord(staleWal));

    // MANIFEST: adds 4 & 5, deletes 4, trivially moves 5 from L0 -> L1, sets logNumber=7
    const manifest = Buffer.concat([
      encodeLogRecord(buildManifestEdit({ newFiles: [{ level: 0, fileNum: 4n }, { level: 0, fileNum: 5n }] })),
      encodeLogRecord(buildManifestEdit({
        logNumber: 7n,
        deletedFiles: [{ level: 0, fileNum: 4n }, { level: 0, fileNum: 5n }],
        newFiles: [{ level: 1, fileNum: 5n }],
      })),
    ]);
    fs.writeFileSync(path.join(levelDbDir, "MANIFEST-000002"), manifest);
    fs.writeFileSync(path.join(levelDbDir, "CURRENT"), "MANIFEST-000002\n");

    const origins = readChromiumLocalStorageDirectory(levelDbDir);
    const parsed = origins.get(origin);
    expect(parsed).toBeDefined();
    expect(parsed?.lastModified).toBe(135_000_000_000n);
    expect(Object.fromEntries(parsed!.entries)).toEqual({
      "fleet-console.theme-hint": "dark",
      "fleet-console.rail.outerWidth": "364",
      "fleet-plugin.terminal.font": "한글 폰트 🐟",
      "fleet.empty": "",
      "fleet.theWorld.caughtFishCounts.v1": largeJson,
    });
    expect(decodeChromiumDomString(Buffer.from([0x00, 0x41]))).toBeNull();
    expect(parseChromiumMetaLastModified(encodeMetaValue(42n))).toBe(42n);
  });
});

describe("legacy device storage migration", () => {
  function seedLevelDb(
    userDataDir: string,
    originsSpec: readonly {
      readonly origin: string;
      readonly lastModified: bigint;
      readonly entries: Record<string, string>;
    }[],
  ): string {
    const levelDbDir = path.join(userDataDir, "Local Storage", "leveldb");
    fs.mkdirSync(levelDbDir, { recursive: true });
    const tableEntries: SyntheticTableEntry[] = [];
    let seq = 1n;
    for (const spec of originsSpec) {
      tableEntries.push({ userKey: encodeMetaKey(spec.origin), seqno: seq++, value: encodeMetaValue(spec.lastModified) });
      for (const [k, v] of Object.entries(spec.entries)) {
        tableEntries.push({ userKey: encodeOriginKey(spec.origin, k), seqno: seq++, value: encodeDomString(v) });
      }
    }
    fs.writeFileSync(path.join(levelDbDir, "000005.ldb"), buildSstable(tableEntries, true));
    fs.writeFileSync(
      path.join(levelDbDir, "MANIFEST-000001"),
      encodeLogRecord(buildManifestEdit({ logNumber: 6n, newFiles: [{ level: 0, fileNum: 5n }] })),
    );
    fs.writeFileSync(path.join(levelDbDir, "CURRENT"), "MANIFEST-000001\n");
    fs.writeFileSync(path.join(levelDbDir, "LOCK"), "");
    return levelDbDir;
  }

  it("migrates allowed prefixes verbatim from the newest loopback origin, leaves legacy files untouched, logs safely, and runs once", () => {
    const userDataDir = makeTempDir("fleet-migrate-ok-");
    const levelDbDir = seedLevelDb(userDataDir, [
      {
        origin: "http://127.0.0.1:41000",
        lastModified: 100n,
        entries: { "fleet-console.theme-hint": "dark", "fleet.old-only": "stale" },
      },
      {
        origin: "http://127.0.0.1:52345",
        lastModified: 200n,
        entries: {
          "fleet-console.theme-hint": "light",
          "fleet.theWorld.caughtFishCounts.v1": "{\"carp\":7}",
          "fleet-plugin.terminal.font": "한글-Font-🐟",
          "fleet.empty": "",
          "other.vendor.secret": "super-secret-value",
        },
      },
      {
        origin: "https://remote.example.com:6768",
        lastModified: 999n,
        entries: { "fleet-console.theme-hint": "remote-must-be-ignored" },
      },
    ]);
    const beforeHashes = hashDirectory(levelDbDir);
    const logs: string[] = [];

    const first = migrateLegacyDeviceStorage({ userDataDir, log: (m) => logs.push(m) });
    expect(first).toEqual({
      status: "migrated",
      selectedOrigin: "http://127.0.0.1:52345",
      selectedPort: 52345,
      discardedOrigins: 1,
      migratedCount: 4,
      droppedCount: 0,
      totalBytes: expect.any(Number),
    });

    // Privacy check: log line names port and counts, NEVER keys or values.
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("port=52345");
    expect(logs[0]).toContain("discardedOrigins=1");
    expect(logs[0]).not.toContain("theme-hint");
    expect(logs[0]).not.toContain("super-secret-value");
    expect(logs[0]).not.toContain("한글-Font-🐟");

    // Legacy LevelDB directory must remain byte-for-byte untouched for rollback.
    expect(hashDirectory(levelDbDir)).toEqual(beforeHashes);

    // DeviceStorage reads the migrated JSON cleanly.
    const storagePath = path.join(userDataDir, "desktop-device-storage.json");
    const store = createDeviceStorage(storagePath, { flushDelayMs: 0 });
    expect(store.snapshot().entries).toEqual({
      "fleet-console.theme-hint": "light",
      "fleet.theWorld.caughtFishCounts.v1": "{\"carp\":7}",
      "fleet-plugin.terminal.font": "한글-Font-🐟",
      "fleet.empty": "",
    });

    // Mutate in new shell and re-run migration: one-shot sentinel prevents overwrite.
    store.applyEntries([{ key: "fleet-console.theme-hint", value: "midnight" }]);
    store.flush();
    const second = migrateLegacyDeviceStorage({ userDataDir, log: (m) => logs.push(m) });
    expect(second).toEqual({ status: "already_migrated" });
    expect(createDeviceStorage(storagePath).get("fleet-console.theme-hint")).toBe("midnight");
  });

  it("prefers the console.lock origin over a newer loopback origin when present among candidates", () => {
    const userDataDir = makeTempDir("fleet-migrate-lock-");
    const lockPath = path.join(userDataDir, "console.lock");
    fs.writeFileSync(lockPath, JSON.stringify({ endpoint: "http://127.0.0.1:41000/" }));
    seedLevelDb(userDataDir, [
      { origin: "http://127.0.0.1:41000", lastModified: 100n, entries: { "fleet-console.theme-hint": "locked-home" } },
      { origin: "http://127.0.0.1:52000", lastModified: 900n, entries: { "fleet-console.theme-hint": "other-loopback" } },
    ]);

    const result = migrateLegacyDeviceStorage({ userDataDir, consoleLockPath: lockPath });
    expect(result).toMatchObject({ status: "migrated", selectedPort: 41000, discardedOrigins: 1 });
    expect(createDeviceStorage(path.join(userDataDir, "desktop-device-storage.json")).get("fleet-console.theme-hint")).toBe("locked-home");

    // Direct unit check on tie-breakers when preferredOrigin is absent
    const direct = selectAuthoritativeLegacyOrigin(new Map([
      ["http://127.0.0.1:40001", { origin: "http://127.0.0.1:40001", lastModified: 50n, entries: new Map([["fleet.a", "1"]]) }],
      ["http://127.0.0.1:40002", { origin: "http://127.0.0.1:40002", lastModified: 50n, entries: new Map([["fleet.a", "1"], ["fleet.b", "2"]]) }],
    ]));
    expect(direct?.selected.port).toBe(40002);
  });

  it("enforces deterministic 5 MiB tier + size eviction priority", () => {
    const raw = new Map<string, string>([
      ["fleet-console.theme-hint", "light"], // Tier 1
      ["fleet-console.browser.columnWidth", "560"], // Tier 1
      ["fleet-plugin.terminal.font", "Menlo"], // Tier 2 (small)
      ["fleet.theWorld.huge", "x".repeat(200)], // Tier 2 (large)
      ["fleet-console.canvas.theater-1", "chat"], // Tier 3 (small)
      ["fleet-console.pane.width.p1", "y".repeat(200)], // Tier 3 (large)
      ["fleet-console.conversation.taskforce.lastTab", "taskforce-overview"], // Retired (excluded)
    ]);
    // Budget fits Tier 1 (~65B) + small Tier 2 (~31B) + small Tier 3 (~34B), drops huge Tier 2 & huge Tier 3.
    const capped = capLegacyStorageEntries(raw, 160);
    expect(capped.entries["fleet-console.theme-hint"]).toBe("light");
    expect(capped.entries["fleet-console.browser.columnWidth"]).toBe("560");
    expect(capped.entries["fleet-plugin.terminal.font"]).toBe("Menlo");
    expect(capped.entries["fleet-console.canvas.theater-1"]).toBe("chat");
    expect(capped.entries["fleet-console.conversation.taskforce.lastTab"]).toBeUndefined();
    expect(capped.entries["fleet.theWorld.huge"]).toBeUndefined();
    expect(capped.entries["fleet-console.pane.width.p1"]).toBeUndefined();
    expect(capped.droppedCount).toBe(2);
    expect(capped.totalBytes).toBeLessThanOrEqual(160);
  });

  it("marks empty migration on fresh installs and stops retrying after 3 identical parse failures without blocking boot", () => {
    const freshDir = makeTempDir("fleet-migrate-fresh-");
    expect(migrateLegacyDeviceStorage({ userDataDir: freshDir })).toEqual({ status: "no_legacy_data" });
    expect(fs.existsSync(path.join(freshDir, "desktop-device-storage.json"))).toBe(true);
    expect(migrateLegacyDeviceStorage({ userDataDir: freshDir })).toEqual({ status: "already_migrated" });

    const brokenDir = makeTempDir("fleet-migrate-broken-");
    const levelDbDir = path.join(brokenDir, "Local Storage", "leveldb");
    fs.mkdirSync(levelDbDir, { recursive: true });
    fs.writeFileSync(path.join(levelDbDir, "CURRENT"), "NOT-A-MANIFEST\n");
    const logs: string[] = [];

    expect(migrateLegacyDeviceStorage({ userDataDir: brokenDir, log: (m) => logs.push(m) })).toEqual({
      status: "failed",
      errorCode: "leveldb_corrupt_manifest",
      attempts: 1,
    });
    expect(fs.existsSync(path.join(brokenDir, "desktop-device-storage.json"))).toBe(false);

    expect(migrateLegacyDeviceStorage({ userDataDir: brokenDir, log: (m) => logs.push(m) })).toEqual({
      status: "failed",
      errorCode: "leveldb_corrupt_manifest",
      attempts: 2,
    });
    expect(migrateLegacyDeviceStorage({ userDataDir: brokenDir, log: (m) => logs.push(m) })).toEqual({
      status: "failed",
      errorCode: "leveldb_corrupt_manifest",
      attempts: 3,
    });
    // 4th launch stops retrying after 3 identical errors.
    expect(migrateLegacyDeviceStorage({ userDataDir: brokenDir, log: (m) => logs.push(m) })).toEqual({
      status: "abandoned",
      errorCode: "leveldb_corrupt_manifest",
      attempts: 3,
    });
    expect(logs).toHaveLength(3);
  });

  it("matches Chromium CDP localStorage key-for-key on a real synthetic desktop-v0.49.2 LevelDB fixture", () => {
    const fixtureRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "legacy-leveldb-v0.49.2");
    const expected = JSON.parse(fs.readFileSync(path.join(fixtureRoot, "expected-cdp.json"), "utf8")) as {
      readonly olderOrigin: string;
      readonly olderEntries: Record<string, string>;
      readonly newestOrigin: string;
      readonly newestEntries: Record<string, string>;
    };

    // 1. Direct LevelDB parser parity against Chromium CDP ground truth for BOTH origins.
    const parsed = readChromiumLocalStorageDirectory(path.join(fixtureRoot, "leveldb"));
    const olderParsed = parsed.get(expected.olderOrigin);
    const newestParsed = parsed.get(expected.newestOrigin);
    expect(olderParsed).toBeDefined();
    expect(newestParsed).toBeDefined();
    expect(newestParsed!.lastModified > olderParsed!.lastModified).toBe(true);
    expect(Object.fromEntries(olderParsed!.entries)).toEqual(expected.olderEntries);
    expect(Object.fromEntries(newestParsed!.entries)).toEqual(expected.newestEntries);

    // 2. Full migration on a copied userData directory picks the newest origin and keeps only the 3 allowed prefixes.
    const userDataDir = makeTempDir("fleet-v0492-fixture-");
    const targetLevelDb = path.join(userDataDir, "Local Storage", "leveldb");
    fs.mkdirSync(targetLevelDb, { recursive: true });
    fs.cpSync(path.join(fixtureRoot, "leveldb"), targetLevelDb, { recursive: true });

    const beforeHashes = hashDirectory(targetLevelDb);
    const result = migrateLegacyDeviceStorage({ userDataDir });
    const expectedPort = Number(new URL(expected.newestOrigin).port);
    const expectedMigrated = Object.fromEntries(
      Object.entries(expected.newestEntries).filter(([k]) => (
        k.startsWith("fleet-console.") || k.startsWith("fleet.") || k.startsWith("fleet-plugin.")
      )),
    );

    expect(result).toMatchObject({
      status: "migrated",
      selectedOrigin: expected.newestOrigin,
      selectedPort: expectedPort,
      discardedOrigins: 1,
      migratedCount: Object.keys(expectedMigrated).length,
      droppedCount: 0,
    });
    expect(hashDirectory(targetLevelDb)).toEqual(beforeHashes);
    expect(createDeviceStorage(path.join(userDataDir, "desktop-device-storage.json")).snapshot().entries).toEqual(expectedMigrated);
  });
});
