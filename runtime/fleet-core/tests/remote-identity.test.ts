import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";

import { afterEach, describe, expect, it } from "vitest";

import { encodeAccessLink, parseAccessLink } from "../features/remote-access/host/access-link.js";
import { createAccessRegistry, listenerOrigin, type ListenerIdentity } from "../features/remote-access/host/auth.js";
import { createPairedDeviceStore, PAIRED_DEVICE_LIMIT } from "../features/remote-access/host/paired-devices.js";
import { createPairingRoutes } from "../features/remote-access/host/pairing-routes.js";
import { createRemoteJoinGuard } from "../features/remote-access/host/remote-join-guard.js";
import { createRemoteEndpointStore } from "../features/remote-access/host/remote-endpoint.js";
import { createRemoteHostStore } from "../features/remote-access/host/remote-hosts.js";
import { createRemoteIdentityStore, fingerprintOf, fingerprintsMatch, normalizeFingerprint } from "../features/remote-access/host/remote-identity.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { force: true, recursive: true });
});

function createDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-console-identity-"));
  tempDirs.push(dir);
  return dir;
}

describe("remote identity store", () => {
  it("generates a certificate a tls client can verify for the bound address", async () => {
    const identity = await createRemoteIdentityStore(createDir()).ensure("127.0.0.1");
    const certificate = new crypto.X509Certificate(identity.certificatePem);

    // Node의 TLS 클라이언트는 CN이 아니라 SAN으로 호스트를 검증한다.
    expect(certificate.subjectAltName).toContain("127.0.0.1");
    expect(tls.checkServerIdentity("127.0.0.1", certificate.toLegacyObject())).toBeUndefined();
    expect(identity.privateKeyPem).toContain("PRIVATE KEY");
  });

  it("keeps the private key readable only by its owner", async () => {
    const dir = createDir();
    await createRemoteIdentityStore(dir).ensure("127.0.0.1");

    const mode = fs.statSync(path.join(dir, "remote", "identity-key.pem")).mode & 0o777;

    expect(mode).toBe(0o600);
  });
});

describe("fingerprints", () => {

  it("compares fingerprints regardless of separators or case", async () => {
    const identity = await createRemoteIdentityStore(createDir()).ensure("127.0.0.1");
    const compact = normalizeFingerprint(identity.fingerprint).toLowerCase();

    // 마지막 바이트는 고정값이 아니라 실제 값을 뒤집어 바꾼다 — 고정값이면 지문이 마침 그 값으로 끝나는
    // 256분의 1의 인증서에서 "다른 지문"이 원본과 같아져 이 케이스가 무작위로 무너진다.
    const flippedTail = ((Number.parseInt(compact.slice(-2), 16) ^ 0xff) >>> 0).toString(16).padStart(2, "0");

    expect(fingerprintsMatch(identity.fingerprint, compact)).toBe(true);
    expect(fingerprintsMatch(identity.fingerprint, `${compact.slice(0, -2)}${flippedTail}`)).toBe(false);
    expect(fingerprintsMatch(identity.fingerprint, "")).toBe(false);
    // 길이가 다른 값은 접두사가 같아도 통과하면 안 된다.
    expect(fingerprintsMatch(identity.fingerprint, compact.slice(0, 40))).toBe(false);
  });
});

describe("paired device store", () => {
  it("allows atomic in-place replacement at PAIRED_DEVICE_LIMIT and preserves the old entry when persistence fails", () => {
    const dir = createDir();
    let failWrites = false;
    const store = createPairedDeviceStore(dir, {
      fileSystem: {
        writeFileSync(file, data, options) {
          if (failWrites) throw new Error("disk_full");
          fs.writeFileSync(file, data, options);
        },
        renameSync(from, to) {
          fs.renameSync(from, to);
        },
      },
    });

    const first = store.pair({ audience: "remote", access: "monitoring", device: "MacBook" })!;
    for (let i = 1; i < PAIRED_DEVICE_LIMIT; i++) {
      expect(store.pair({ audience: "remote", access: "full", device: `dev-${i}` })).not.toBeNull();
    }
    expect(store.list("remote")).toHaveLength(PAIRED_DEVICE_LIMIT);
    // 상한에서 신규 기기 추가는 거절된다.
    expect(store.pair({ audience: "remote", access: "full", device: "overflow" })).toBeNull();

    // 상한에서도 기존 페어링 교체는 순증가가 0이므로 허용되고 옛 비밀값은 무효화된다.
    const replaced = store.pair({ audience: "remote", access: "full", device: "MacBook Pro", replaceId: first.device.id })!;
    expect(replaced).not.toBeNull();
    expect(replaced.device.id).not.toBe(first.device.id);
    expect(replaced.device.access).toBe("full");
    expect(store.list("remote")).toHaveLength(PAIRED_DEVICE_LIMIT);
    expect(store.peek(first.secret, "remote")).toBeNull();
    expect(store.peek(replaced.secret, "remote")?.id).toBe(replaced.device.id);

    // 디스크 쓰기가 실패하면 메모리·디스크 모두 교체 전 페어링이 그대로 남아야 한다.
    failWrites = true;
    expect(() => store.pair({ audience: "remote", access: "monitoring", device: "broken", replaceId: replaced.device.id })).toThrow("disk_full");
    expect(store.list("remote")).toHaveLength(PAIRED_DEVICE_LIMIT);
    expect(store.peek(replaced.secret, "remote")?.id).toBe(replaced.device.id);
  });

  it("evicts revoked pairings from memory before disk write so revoked devices cannot rejoin even when persistence fails", async () => {
    const dir = createDir();
    let failWrites = false;
    const store = createPairedDeviceStore(dir, {
      fileSystem: {
        writeFileSync(file, data, options) {
          if (failWrites) throw new Error("disk_full");
          fs.writeFileSync(file, data, options);
        },
        renameSync(from, to) {
          fs.renameSync(from, to);
        },
      },
    });
    const listener: ListenerIdentity = {
      audience: "remote",
      host: "127.0.0.1",
      port: 54321,
      origin: listenerOrigin("127.0.0.1", 54321, true),
      secure: true,
      bindAddress: "127.0.0.1",
      bindPort: 54321,
    };
    const routes = createPairingRoutes({
      access: createAccessRegistry(),
      pairedDeviceStore: store,
      remoteJoinGuard: createRemoteJoinGuard(),
      listenerForRequest: () => listener,
      readJsonBody: async () => ({} as never),
      writeJson: (res, status, body) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(body));
      },
      withSecurityHeaders: (extra) => extra,
      broadcastControlChanged: () => undefined,
    });
    const attemptRejoin = async (secret: string): Promise<{ readonly status: number; readonly body: string }> => {
      let status = 0;
      let body = "";
      const req = {
        method: "POST",
        headers: { cookie: `fleet_console_pairing_${listener.port}=${secret}` },
        socket: { remoteAddress: "127.0.0.1" },
      } as unknown as http.IncomingMessage;
      const res = {
        writeHead(code: number) { status = code; return this; },
        end(chunk?: string | Buffer) { if (chunk !== undefined) body += String(chunk); },
      } as unknown as http.ServerResponse;
      await routes.handleAccessJoin(req, res);
      return { status, body };
    };

    const single = store.pair({ audience: "remote", access: "full", device: "Single" })!;
    const bulkA = store.pair({ audience: "remote", access: "full", device: "Bulk-A" })!;
    const bulkB = store.pair({ audience: "remote", access: "monitoring", device: "Bulk-B" })!;

    failWrites = true;
    // 1. revoke 중 디스크 쓰기가 실패해도 메모리에서 즉시 빠져 peek·resolve null + POST /api/v1/join 401.
    expect(() => store.revoke(single.device.id)).toThrow("disk_full");
    expect(store.peek(single.secret, "remote")).toBeNull();
    expect(store.resolve(single.secret, "remote")).toBeNull();
    expect(await attemptRejoin(single.secret)).toMatchObject({ status: 401 });

    // 2. revokeAll 중 디스크 쓰기가 실패해도 해당 audience 전부 메모리에서 즉시 빠져 재합류가 401로 막힌다.
    expect(() => store.revokeAll("remote")).toThrow("disk_full");
    for (const entry of [bulkA, bulkB]) {
      expect(store.peek(entry.secret, "remote")).toBeNull();
      expect(store.resolve(entry.secret, "remote")).toBeNull();
      expect(await attemptRejoin(entry.secret)).toMatchObject({ status: 401 });
    }
  });
});

/**
 * 공표한 포트는 신원과 같은 성격의 사실이다 — 손님이 돌아올 때 믿는 것. 그래서 같은
 * 디렉터리에 살고, 손님을 전부 내보내는 자리에서만 놓인다.
 */
