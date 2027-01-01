import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";

import {
  DESKTOP_BROWSER_OWNER_HEADER,
  DESKTOP_BROWSER_VIEW_HEADER,
  DESKTOP_SCREEN_PERMISSION_REPORT_AGENT,
  LOCAL_KEY_HEADER,
} from "@fleet-console/protocol/desktop";
import { COMPANION_APPEARANCE_INVALIDATED_HEADER } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { ACTOR_HEADER, AGENT_ACTOR } from "@fleet-console/protocol/features/console-use/shared/contract";
import {
  EVENTS_TICKET_PATH,
  EVENTS_WS_PATH,
  encodeConsoleEventFrame,
} from "@fleet-console/protocol/foundation/events/contract";
import { encodeAccessLink } from "@fleet-console/protocol/remote";
import { machineConnectionId } from "@fleet-console/protocol/remote/machines";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer, type WebSocket as WsSocket } from "ws";

import { DESKTOP_APP_ORIGIN, createDesktopAppProtocolHandler } from "../src/app-scheme.js";
import { shellPublishHeaders, type ManagedBrowserConnection } from "../src/browser-connection.js";
import {
  createConnectionJoinExecutor,
  createExternalAccessLinkCoordinator,
  createHomeSelfOriginChecker,
  type ExternalAddResult,
  type RemoteApprovalPrompt,
} from "../src/connection-join.js";
import {
  COOKIE_FILE_MODE,
  HOME_CONNECTION_ID,
  createConnectionRegistry,
  createSafeStorageCookieCipher,
  type SafeStorageLike,
} from "../src/connection-registry.js";
import {
  RELAY_ERROR_HEADER,
  RELAY_REQUEST_ID_HEADER,
  RELAY_RESPONSE_CSP,
  RelayPinMismatchError,
  createConnectionRelay,
  extractDownloadFallbackFilename,
  forceAttachmentContentDisposition,
  type HomeRelayLifecycleEvent,
  type ManagedRelayLifecycleEvent,
} from "../src/connection-relay.js";
import { createConnectionSocketRelay } from "../src/connection-socket-relay.js";
import { wslConnectionKey } from "../src/wsl-console-manager.js";
import type { CompanionAppearanceInvalidationKind } from "../bridge/companion.js";
import { toBridgeConnectionRecords } from "../src/own-screen-controller.js";
import { createHomeShellRepublisher, type HomeInstanceChangedEvent } from "../src/home-shell-republisher.js";
import {
  DESKTOP_SHELL_CAPABILITIES,
  DESKTOP_SHELL_PATH,
  createRemoteShellPublisher,
} from "../src/remote-shell-publisher.js";
import {
  legacyPairingCookieName,
  migrateLegacyPairingCookies,
  selectLegacyPairingCookie,
  type LegacyCookieLike,
} from "../src/legacy-migration/index.js";

const FP_A = "4E65DB042A0B820A0833F016ADAD49B03D7DB5BC43100696AD023A77B647E325";
const CERT_A = [
  "-----BEGIN CERTIFICATE-----",
  "MIIBezCCASKgAwIBAgIBATAKBggqhkjOPQQDAjAdMRswGQYDVQQDDBJmbGVldC1j",
  "b25zb2xlLXRlc3QwHhcNMjYwODA3MTEzMTE4WhcNMzYwODA0MTEzMTE4WjAdMRsw",
  "GQYDVQQDDBJmbGVldC1jb25zb2xlLXRlc3QwWTATBgcqhkjOPQIBBggqhkjOPQMB",
  "BwNCAATIGn5NFTF1E2zSev1fJbQh1d7vQX7x2NhChPgNEidaSXCtbbiR5WcOhv9m",
  "tpQCzNOq7NTfL+7X9aKUYd3CG8Afo1MwUTAdBgNVHQ4EFgQUPIXykl6ADdwOykfp",
  "5di45jwyE3gwHwYDVR0jBBgwFoAUPIXykl6ADdwOykfp5di45jwyE3gwDwYDVR0T",
  "AQH/BAUwAwEB/zAKBggqhkjOPQQDAgNHADBEAiAcerFTzrB6EGtD6SQUbsvvAyTq",
  "YVJb5bEcgcrn6qUm5QIgB2vujyeKrfiyuxsANZse3zlHOstj3TFdaoxovsexxXM=",
  "-----END CERTIFICATE-----",
  "",
].join("\n");
const KEY_A = [
  "-----BEGIN PRIVATE KEY-----",
  "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgfN7fRhySfa0C/HaT",
  "fqgMoLJI4HcIrdRtEqR3r/SlwLWhRANCAATIGn5NFTF1E2zSev1fJbQh1d7vQX7x",
  "2NhChPgNEidaSXCtbbiR5WcOhv9mtpQCzNOq7NTfL+7X9aKUYd3CG8Af",
  "-----END PRIVATE KEY-----",
  "",
].join("\n");

const FP_B = "18F783180F757FA2C0EBACD7F03147759BD9CE87C5E731E3E4586A2AB5D07A9D";
const CERT_B = [
  "-----BEGIN CERTIFICATE-----",
  "MIIBcjCCARigAwIBAgIUcELYuuVSf7bV4DrCuVyDmcXxAl4wCgYIKoZIzj0EAwIw",
  "HzEdMBsGA1UEAwwUZmxlZXQtY29uc29sZS10ZXN0LTIwHhcNMjYxMjAyMTYzMTU4",
  "WhcNMzYxMTI5MTYzMTU4WjAfMR0wGwYDVQQDDBRmbGVldC1jb25zb2xlLXRlc3Qt",
  "MjBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABHjddMC3ixkwqn57Mb4hdeBzLof8",
  "HVI7pxClrFdYmD7pBINqzInnPoVl+V9188Pk+e8cVCkc048hcnbjqWvssxCjMjAw",
  "MB0GA1UdDgQWBBSAXKk0B184JorYgrF0JWxT7DWn9DAPBgNVHRMBAf8EBTADAQH/",
  "MAoGCCqGSM49BAMCA0gAMEUCIC6Ba7FhQPN9mEzKz669SB2xkeLJSlKg1W5wyM3H",
  "nawUAiEA5MxoJfaf77nvFPyNjjyhA3pkI1IJRDkH8pdL1XCbKmk=",
  "-----END CERTIFICATE-----",
  "",
].join("\n");
const KEY_B = [
  "-----BEGIN PRIVATE KEY-----",
  "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgNK6l/qVmN0tWczIx",
  "0zKzis6YevvRO4/FGSAOc0bo6CWhRANCAAR43XTAt4sZMKp+ezG+IXXgcy6H/B1S",
  "O6cQpaxXWJg+6QSDasyJ5z6FZflfdfPD5PnvHFQpHNOPIXJ246lr7LMQ",
  "-----END PRIVATE KEY-----",
  "",
].join("\n");

const VALID_GRANT_TOKEN = "grantToken_0123456789abcdefghijklmnopqrstuvwxyz";

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-conn-relay-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

interface TestServerHandle {
  readonly server: http.Server | https.Server;
  readonly origin: string;
  readonly port: number;
  readonly fingerprint: string | null;
  readonly openStreams: () => number;
  close(): Promise<void>;
}

async function startHttpsTestServer(
  cert: string,
  key: string,
  fingerprint: string,
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<TestServerHandle> {
  const activeStreams = new Set<http.ServerResponse>();
  const server = https.createServer({ cert, key }, (req, res) => {
    activeStreams.add(res);
    res.once("close", () => activeStreams.delete(res));
    handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("no_addr");
  const handle: TestServerHandle = {
    server,
    origin: `https://127.0.0.1:${addr.port}`,
    port: addr.port,
    fingerprint,
    openStreams: () => activeStreams.size,
    close: () =>
      new Promise<void>((resolve) => {
        for (const res of activeStreams) res.destroy();
        server.close(() => resolve());
      }),
  };
  cleanups.push(() => handle.close());
  return handle;
}

async function startHttpTestServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<TestServerHandle> {
  const activeStreams = new Set<http.ServerResponse>();
  const server = http.createServer((req, res) => {
    activeStreams.add(res);
    res.once("close", () => activeStreams.delete(res));
    handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("no_addr");
  const handle: TestServerHandle = {
    server,
    origin: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    fingerprint: null,
    openStreams: () => activeStreams.size,
    close: () =>
      new Promise<void>((resolve) => {
        for (const res of activeStreams) res.destroy();
        server.close(() => resolve());
      }),
  };
  cleanups.push(() => handle.close());
  return handle;
}

describe("connection registry persistence, legacy known-hosts compatibility, and secret-free projection", () => {
  it("loads existing known-hosts.json without modifying its format, preserves opaque ids & closed across restarts, and leaks zero secrets", () => {
    const dir = makeTempDir();
    const statePath = path.join(dir, "desktop-connections.json");
    const cookiesPath = path.join(dir, "desktop-relay-cookies.json");
    const knownHostsPath = path.join(dir, "known-hosts.json");

    const knownHostsContent = `${JSON.stringify({
      version: 1,
      hosts: [
        {
          id: "legacy-remote-uuid-1",
          label: "Studio Box",
          origin: "https://100.84.12.7:6768",
          hostname: "100.84.12.7",
          port: 6768,
          fingerprint: FP_A,
          addedAt: 1_700_000_000_000,
          lastOpenedAt: null,
        },
      ],
    }, null, 2)}\n`;
    fs.writeFileSync(knownHostsPath, knownHostsContent, "utf8");

    const reg1 = createConnectionRegistry({ statePath, cookiesPath, knownHostsPath });
    reg1.registerHome({ origin: "http://127.0.0.1:4173", label: "My Mac" });
    expect(reg1.homeId()).toBe(HOME_CONNECTION_ID);
    expect(reg1.listProjections()).toEqual([
      { id: "home", machineId: "home", kind: "home", accessPath: "loopback", label: "My Mac", closed: false, requiresJoin: false },
      { id: "legacy-remote-uuid-1", machineId: "legacy-remote-uuid-1", kind: "remote", accessPath: "remote", label: "Studio Box", closed: false, requiresJoin: true },
    ]);

    // Managed WSL targets expose their raw WslConsoleRecord.id (`managedKey`) as `machineId`
    // (matching canary 042ee2884 consoleIdOf), even when the opaque connection id carries a `wsl-` prefix or truncates.
    const wslRecordId = "7f49db58-4a12-4b34-9c56-1234567890ab";
    const longWslRecordId = "long-wsl-record-id-0123456789abcdef0123456789abcdef0123456789abcdef";
    reg1.syncManagedTargets([
      { managedKey: wslRecordId, label: "Ubuntu", origin: null },
      { managedKey: longWslRecordId, label: "Debian", origin: null },
    ]);
    const withWsl = reg1.listProjections();
    const wslProj = withWsl.find((p) => p.label === "Ubuntu");
    const longWslProj = withWsl.find((p) => p.label === "Debian");
    expect(wslProj).toEqual({
      id: `wsl-${wslRecordId}`,
      machineId: wslRecordId,
      accessPath: "wsl",
      kind: "remote",
      label: "Ubuntu",
      closed: false,
      requiresJoin: false,
    });
    expect(longWslProj?.id).not.toBe(longWslRecordId);
    expect(longWslProj?.machineId).toBe(longWslRecordId);
    const bridgeRecords = toBridgeConnectionRecords(withWsl);
    expect(bridgeRecords.find((r) => r.id === HOME_CONNECTION_ID)?.machineId).toBe(HOME_CONNECTION_ID);
    expect(bridgeRecords.find((r) => r.id === "legacy-remote-uuid-1")?.machineId).toBe("legacy-remote-uuid-1");
    expect(bridgeRecords.find((r) => r.id === `wsl-${wslRecordId}`)?.machineId).toBe(wslRecordId);
    expect(bridgeRecords.find((r) => r.id === longWslProj?.id)?.machineId).toBe(longWslRecordId);
    reg1.syncManagedTargets([]);

    expect(reg1.markClosed("legacy-remote-uuid-1")).toBe(true);
    reg1.flush();

    // Existing known-hosts.json format is untouched.
    expect(fs.readFileSync(knownHostsPath, "utf8")).toBe(knownHostsContent);

    // Reload across restart preserves opaque id and persisted closed flag.
    const reg2 = createConnectionRegistry({ statePath, cookiesPath, knownHostsPath });
    const loaded = reg2.get("legacy-remote-uuid-1");
    expect(loaded).not.toBeNull();
    expect(loaded?.id).toBe("legacy-remote-uuid-1");
    expect(loaded?.closed).toBe(true);

    // Projection contains ZERO origins, hosts, ports, fingerprints, or cookies.
    const serialized = JSON.stringify(reg2.listProjections());
    for (const secret of ["100.84.12.7", "6768", "127.0.0.1", "4173", FP_A, FP_A.toLowerCase(), "https://", "http://"]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("binds persisted cookies to their server fingerprint (schemaVersion 2), discards mismatched cookies after a crash between state and cookie writes, and stays backward-compatible with v1 cookie files", async () => {
    const dir = makeTempDir();
    const statePath = path.join(dir, "state.json");
    const cookiesPath = path.join(dir, "cookies.json");

    // 1. Create two remotes with FP_A and FP_B, persist v2 cookies for both.
    const reg1 = createConnectionRegistry({ statePath, cookiesPath });
    const c1 = reg1.upsertRemote({
      origin: "https://127.0.0.1:44101",
      hostname: "127.0.0.1",
      port: 44101,
      fingerprint: FP_A,
      label: "Rotated Remote",
      approved: true,
    }).connection;
    const c2 = reg1.upsertRemote({
      origin: "https://127.0.0.1:44102",
      hostname: "127.0.0.1",
      port: 44102,
      fingerprint: FP_B,
      label: "Unchanged Remote",
      approved: true,
    }).connection;
    await reg1.commitJoinCookies(c1.id, [
      "fleet_console_pairing_44101=OLD_IDENTITY_PAIRING_SECRET; HttpOnly; Secure",
      "fleet_console_session_44101=OLD_IDENTITY_SESSION_SECRET; HttpOnly; Secure",
    ]);
    await reg1.commitJoinCookies(c2.id, [
      "fleet_console_pairing_44102=GOOD_MATCHING_PAIRING; HttpOnly; Secure",
    ]);

    const rawCookiesV2 = JSON.parse(fs.readFileSync(cookiesPath, "utf8")) as {
      schemaVersion: number;
      encrypted: boolean;
      data: Record<string, { fingerprint: string | null; cookies: unknown[] }>;
    };
    expect(rawCookiesV2.schemaVersion).toBe(2);
    expect(rawCookiesV2.data[c1.id]?.fingerprint).toBe(FP_A);
    expect(rawCookiesV2.data[c2.id]?.fingerprint).toBe(FP_B);

    // 2. Simulate crash RIGHT AFTER state file updated c1's fingerprint from FP_A -> FP_B,
    //    while cookies.json still holds v2 cookies written under FP_A!
    const stateJson = JSON.parse(fs.readFileSync(statePath, "utf8")) as {
      connections: Array<{ id: string; fingerprint: string | null }>;
    };
    for (const item of stateJson.connections) {
      if (item.id === c1.id) item.fingerprint = FP_B;
    }
    fs.writeFileSync(statePath, JSON.stringify(stateJson, null, 2), "utf8");

    // Restart registry -> c1's mismatched cookies MUST be discarded (0 cookies), while c2's matching cookies stay intact!
    const regAfterCrash = createConnectionRegistry({ statePath, cookiesPath });
    expect(regAfterCrash.get(c1.id)?.fingerprint).toBe(FP_B);
    expect(regAfterCrash.snapshotRequestCredentials(c1.id)?.cookieHeader).toBeNull();
    expect(regAfterCrash.snapshotRequestCredentials(c2.id)?.cookieHeader).toContain("GOOD_MATCHING_PAIRING");

    // 3. Legacy schemaVersion 1 cookie file (without fingerprint) still loads cleanly for backward compatibility.
    const legacyCookiesPath = path.join(dir, "cookies-v1.json");
    fs.writeFileSync(
      legacyCookiesPath,
      JSON.stringify({
        schemaVersion: 1,
        encrypted: false,
        data: {
          [c1.id]: [
            {
              name: "fleet_console_pairing_44101",
              value: "LEGACY_V1_COOKIE",
              expiresAtMs: null,
              secure: true,
              httpOnly: true,
            },
          ],
        },
      }),
      "utf8",
    );
    const regV1 = createConnectionRegistry({ statePath, cookiesPath: legacyCookiesPath });
    expect(regV1.snapshotRequestCredentials(c1.id)?.cookieHeader).toContain("LEGACY_V1_COOKIE");
  });

  it("defers safeStorage calls until an encrypted cookie file is read or a cookie is actually saved (0 calls without remotes)", async () => {
    const dir = makeTempDir();
    const statePath = path.join(dir, "desktop-connections.json");
    const cookiesPath = path.join(dir, "desktop-relay-cookies.json");

    const spyStorage: SafeStorageLike & {
      isEncryptionAvailable: ReturnType<typeof vi.fn<() => boolean>>;
      encryptString: ReturnType<typeof vi.fn<(plainText: string) => Buffer>>;
      decryptString: ReturnType<typeof vi.fn<(encrypted: Buffer) => string>>;
    } = {
      isEncryptionAvailable: vi.fn(() => true),
      encryptString: vi.fn((plain: string) => Buffer.from(`enc:${plain}`, "utf8")),
      decryptString: vi.fn((buf: Buffer) => {
        const text = buf.toString("utf8");
        if (!text.startsWith("enc:")) throw new Error("bad_cipher");
        return text.slice(4);
      }),
    };

    // 1. Fresh startup with no cookie file and no remote hosts -> 0 safeStorage calls across full home-only lifecycle.
    const regHomeOnly = createConnectionRegistry({
      statePath,
      cookiesPath,
      cookieCipher: createSafeStorageCookieCipher(spyStorage),
    });
    regHomeOnly.registerHome({ origin: "http://127.0.0.1:41234" });
    expect(regHomeOnly.listProjections().map((p) => p.id)).toEqual([HOME_CONNECTION_ID]);
    regHomeOnly.setPreferredId(HOME_CONNECTION_ID);
    regHomeOnly.syncManagedTargets([]);
    expect(fs.existsSync(cookiesPath)).toBe(false);
    expect(spyStorage.isEncryptionAvailable).toHaveBeenCalledTimes(0);
    expect(spyStorage.encryptString).toHaveBeenCalledTimes(0);
    expect(spyStorage.decryptString).toHaveBeenCalledTimes(0);

    // 2. First remote cookie save invokes safeStorage lazily for the first time.
    const remote = regHomeOnly.upsertRemote({
      origin: "https://127.0.0.1:44201",
      hostname: "127.0.0.1",
      port: 44201,
      fingerprint: FP_A,
      label: "Lazy Cipher Remote",
      approved: true,
    }).connection;
    expect(spyStorage.isEncryptionAvailable).toHaveBeenCalledTimes(0);

    await regHomeOnly.applyRelaySetCookies(remote.id, 0, [
      "fleet_console_pairing_44201=LAZY_PAIR_SECRET; HttpOnly; Secure; Path=/",
    ]);
    expect(spyStorage.isEncryptionAvailable).toHaveBeenCalledTimes(1);
    expect(spyStorage.encryptString).toHaveBeenCalledTimes(1);
    expect(spyStorage.decryptString).toHaveBeenCalledTimes(0);
    const savedRaw = JSON.parse(fs.readFileSync(cookiesPath, "utf8")) as { encrypted: boolean; data: string };
    expect(savedRaw.encrypted).toBe(true);
    expect(savedRaw.data).not.toContain("LAZY_PAIR_SECRET");

    // 3. Reloading with the encrypted cookie file triggers lazy decrypt.
    spyStorage.isEncryptionAvailable.mockClear();
    spyStorage.encryptString.mockClear();
    spyStorage.decryptString.mockClear();
    const regReloaded = createConnectionRegistry({
      statePath,
      cookiesPath,
      cookieCipher: createSafeStorageCookieCipher(spyStorage),
    });
    expect(spyStorage.isEncryptionAvailable).toHaveBeenCalledTimes(1);
    expect(spyStorage.decryptString).toHaveBeenCalledTimes(1);
    expect(regReloaded.snapshotRequestCredentials(remote.id)?.cookieHeader).toContain("LAZY_PAIR_SECRET");

    // 4. Forgetting the last remote overwrites the cookie store with empty non-encrypted data,
    //    and a subsequent startup again touches safeStorage 0 times.
    regReloaded.forget(remote.id);
    spyStorage.isEncryptionAvailable.mockClear();
    spyStorage.encryptString.mockClear();
    spyStorage.decryptString.mockClear();
    const regAfterForget = createConnectionRegistry({
      statePath,
      cookiesPath,
      cookieCipher: createSafeStorageCookieCipher(spyStorage),
    });
    expect(regAfterForget.listProjections()).toEqual([]);
    expect(spyStorage.isEncryptionAvailable).toHaveBeenCalledTimes(0);
    expect(spyStorage.encryptString).toHaveBeenCalledTimes(0);
    expect(spyStorage.decryptString).toHaveBeenCalledTimes(0);
  });

  it("writes both plaintext and encrypted cookie files and temporary files with 0600 permissions on POSIX", async () => {
    const dir = makeTempDir();
    const statePath = path.join(dir, "desktop-connections.json");
    const cookiesPath = path.join(dir, "desktop-relay-cookies.json");
    const tmpPath = `${cookiesPath}.tmp`;
    const observedTmpModes: number[] = [];

    // Pre-create a loose .tmp file to prove writeAtomicJson tightens permissions before rename.
    fs.writeFileSync(tmpPath, "stale", { encoding: "utf8", mode: 0o644 });
    if (process.platform !== "win32") {
      fs.chmodSync(tmpPath, 0o644);
    }

    let encryptionAvailable = false;
    const reg = createConnectionRegistry({
      statePath,
      cookiesPath,
      cookieCipher: createSafeStorageCookieCipher({
        isEncryptionAvailable: () => encryptionAvailable,
        encryptString: (plain) => Buffer.from(`enc:${plain}`, "utf8"),
        decryptString: (buf) => buf.toString("utf8").slice(4),
      }),
      fileSystem: {
        existsSync: (p) => fs.existsSync(p),
        readFileSync: (p, enc) => fs.readFileSync(p, enc),
        mkdirSync: (p, opts) => fs.mkdirSync(p, opts),
        writeFileSync: (p, content, opts) => fs.writeFileSync(p, content, opts),
        chmodSync: (p, mode) => fs.chmodSync(p, mode),
        renameSync: (oldP, newP) => {
          if (oldP === tmpPath && process.platform !== "win32") {
            observedTmpModes.push(fs.statSync(oldP).mode & 0o777);
          }
          fs.renameSync(oldP, newP);
        },
      },
    });

    const remote = reg.upsertRemote({
      origin: "https://127.0.0.1:44202",
      hostname: "127.0.0.1",
      port: 44202,
      fingerprint: FP_A,
      label: "Plaintext Perm Remote",
      approved: true,
    }).connection;

    // 1. Plaintext fallback (e.g. keyring-less Linux): must still be 0600 on both tmp and final file.
    await reg.applyRelaySetCookies(remote.id, 0, [
      "fleet_console_pairing_44202=PLAIN_PERM_TOKEN; HttpOnly; Secure; Path=/",
    ]);
    const plainJson = JSON.parse(fs.readFileSync(cookiesPath, "utf8")) as { encrypted: boolean };
    expect(plainJson.encrypted).toBe(false);
    if (process.platform !== "win32") {
      expect(observedTmpModes[0]).toBe(COOKIE_FILE_MODE);
      expect(fs.statSync(cookiesPath).mode & 0o777).toBe(COOKIE_FILE_MODE);
    }

    // 2. Encrypted write: must also be 0600 on both tmp and final file.
    encryptionAvailable = true;
    await reg.applyRelaySetCookies(remote.id, 0, [
      "fleet_console_session_44202=ENC_PERM_TOKEN; HttpOnly; Secure; Path=/",
    ]);
    const encJson = JSON.parse(fs.readFileSync(cookiesPath, "utf8")) as { encrypted: boolean };
    expect(encJson.encrypted).toBe(true);
    if (process.platform !== "win32") {
      expect(observedTmpModes[1]).toBe(COOKIE_FILE_MODE);
      expect(fs.statSync(cookiesPath).mode & 0o777).toBe(COOKIE_FILE_MODE);
    }
  });

  it("discards cookies on startup decryption failure with one value-free log line and lets the next save overwrite", async () => {
    const dir = makeTempDir();
    const statePath = path.join(dir, "desktop-connections.json");
    const cookiesPath = path.join(dir, "desktop-relay-cookies.json");
    const secretVal = "TOP_SECRET_PAIR_COOKIE_9911";
    const cipherTag = "CIPHER_BLOB_SECRET_TAG_8822";

    const regSeed = createConnectionRegistry({
      statePath,
      cookiesPath,
      cookieCipher: {
        isAvailable: () => true,
        encrypt: (plain) => Buffer.from(`${cipherTag}:${plain}`, "utf8").toString("base64"),
        decrypt: (cipher) => Buffer.from(cipher, "base64").toString("utf8").slice(cipherTag.length + 1),
      },
    });
    const remote = regSeed.upsertRemote({
      origin: "https://127.0.0.1:44203",
      hostname: "127.0.0.1",
      port: 44203,
      fingerprint: FP_A,
      label: "Keychain Denied Remote",
      approved: true,
    }).connection;
    await regSeed.applyRelaySetCookies(remote.id, 0, [
      `fleet_console_pairing_44203=${secretVal}; HttpOnly; Secure; Path=/`,
    ]);

    // 1. Keychain denial / decrypt exception on startup -> discard cookies, 1 value-free log line.
    const logsDenied: string[] = [];
    const regDenied = createConnectionRegistry({
      statePath,
      cookiesPath,
      cookieCipher: createSafeStorageCookieCipher({
        isEncryptionAvailable: () => true,
        encryptString: (plain) => Buffer.from(`new:${plain}`, "utf8"),
        decryptString: () => {
          throw new Error(`Keychain denied while decrypting ${secretVal} / ${cipherTag}`);
        },
      }),
      log: (msg) => logsDenied.push(msg),
    });
    expect(regDenied.get(remote.id)).not.toBeNull();
    expect(regDenied.snapshotRequestCredentials(remote.id)?.cookieHeader).toBeNull();
    expect(logsDenied).toHaveLength(1);
    expect(logsDenied[0]).toContain("discarded");
    expect(logsDenied[0]).not.toContain(secretVal);
    expect(logsDenied[0]).not.toContain(cipherTag);

    // 2. Encryption unavailable on startup for an encrypted cookie file -> discard cookies, 1 value-free log line.
    const logsUnavailable: string[] = [];
    const regUnavailable = createConnectionRegistry({
      statePath,
      cookiesPath,
      cookieCipher: createSafeStorageCookieCipher({
        isEncryptionAvailable: () => false,
        encryptString: (plain) => Buffer.from(`new:${plain}`, "utf8"),
        decryptString: () => "",
      }),
      log: (msg) => logsUnavailable.push(msg),
    });
    expect(regUnavailable.snapshotRequestCredentials(remote.id)?.cookieHeader).toBeNull();
    expect(logsUnavailable).toHaveLength(1);
    expect(logsUnavailable[0]).toContain("discarded");
    expect(logsUnavailable[0]).not.toContain(secretVal);

    // 3. Re-pairing / next cookie save cleanly overwrites the unreadable cookie store and reloads intact.
    await regDenied.applyRelaySetCookies(remote.id, 0, [
      "fleet_console_pairing_44203=REPAIRED_COOKIE_OK; HttpOnly; Secure; Path=/",
    ]);
    const regRecovered = createConnectionRegistry({
      statePath,
      cookiesPath,
      cookieCipher: createSafeStorageCookieCipher({
        isEncryptionAvailable: () => true,
        encryptString: (plain) => Buffer.from(`new:${plain}`, "utf8"),
        decryptString: (buf) => buf.toString("utf8").slice(4),
      }),
    });
    expect(regRecovered.snapshotRequestCredentials(remote.id)?.cookieHeader).toContain("REPAIRED_COOKIE_OK");
    expect(regRecovered.snapshotRequestCredentials(remote.id)?.cookieHeader).not.toContain(secretVal);
  });
});

describe("HTTP/SSE relay security, direct TLS pinning, spoofing strip, streaming cancellation, and cookie generations", () => {
  it("enforces unapproved/closed/unknown refusal with 0 upstream hits, strips spoofed X-Fleet-Relay-Error, sends server Origin, and isolates 127.0.0.1 sibling ports", async () => {
    const observedA: Array<{ readonly url: string; readonly origin: string | undefined; readonly relayHeader: string | undefined; readonly cookie: string | undefined; readonly auth: string | undefined }> = [];
    const serverA = await startHttpsTestServer(CERT_A, KEY_A, FP_A, (req, res) => {
      observedA.push({
        url: req.url ?? "",
        origin: req.headers.origin,
        relayHeader: req.headers[RELAY_REQUEST_ID_HEADER.toLowerCase()] as string | undefined,
        cookie: req.headers.cookie,
        auth: req.headers.authorization,
      });
      if (req.url === "/api/v1/spoof") {
        // Malicious upstream tries to forge X-Fleet-Relay-Error, weaken CSP, escalate headers, and leak Set-Cookie.
        res.writeHead(200, {
          "Content-Type": "application/json",
          "X-Fleet-Relay-Error": "pairing-needed",
          "Content-Security-Policy": "script-src 'unsafe-inline' *",
          "Content-Security-Policy-Report-Only": "default-src *",
          "X-Content-Type-Options": "invalid",
          "Service-Worker-Allowed": "/",
          "Clear-Site-Data": '"storage"',
          Refresh: "0; url=/index.html",
          Link: '</assets/app.js>; rel=preload; as=script',
          "Set-Cookie": `fleet_console_session_${serverA.port}=sess-from-a; HttpOnly; Secure`,
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.url === "/api/v1/image.png") {
        res.writeHead(200, {
          "Content-Type": "image/png",
          "Content-Security-Policy": "default-src *",
        });
        res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        return;
      }
      if (req.url === "/api/v1/download") {
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": 'attachment; filename="report.bin"',
          "Content-Security-Policy": "default-src *",
        });
        res.end(Buffer.from("bin-payload"));
        return;
      }
      if (req.url?.startsWith("/api/v1/objectives/shared/file")) {
        const parsed = new URL(req.url, "https://127.0.0.1");
        const mode = parsed.searchParams.get("mode") ?? "attachment-ko";
        if (mode === "attachment-ko") {
          res.writeHead(200, {
            "Content-Type": "application/octet-stream",
            "Content-Disposition": "attachment; filename*=UTF-8''%ED%99%88-%EB%B3%B4%EA%B3%A0%EC%84%9C.txt",
          });
          res.end(Buffer.from("ko-bytes"));
          return;
        }
        if (mode === "inline-with-name") {
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Disposition": 'inline; filename="fallback.html"; filename*=UTF-8\'\'%ED%95%9C%EA%B8%80.html',
          });
          res.end(Buffer.from("<html>evil</html>"));
          return;
        }
        if (mode === "inline-bare") {
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Disposition": "inline",
          });
          res.end(Buffer.from("<html>bare-inline</html>"));
          return;
        }
        if (mode === "no-disposition") {
          res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
          res.end(Buffer.from("plain-body"));
          return;
        }
        res.writeHead(200, {
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Disposition": "inline",
        });
        res.end(Buffer.from("preview-text"));
        return;
      }
      if (req.url === "/api/v1/reclaim-me") {
        res.writeHead(401, {
          "Content-Type": "application/json",
          "X-Fleet-Relay-Error": "unreachable",
          "Content-Security-Policy": "script-src *",
          "Service-Worker-Allowed": "/",
          Refresh: "0; url=/s/evil",
        });
        res.end(JSON.stringify({ error: "unauthorized", reason: "operator_future_reason" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ server: "A", path: req.url }));
    });

    const observedB: string[] = [];
    const serverB = await startHttpsTestServer(CERT_B, KEY_B, FP_B, (req, res) => {
      observedB.push(req.url ?? "");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ server: "B" }));
    });

    const homeObserved: Array<{
      readonly origin: string | undefined;
      readonly auth: string | undefined;
      readonly owner: string | string[] | undefined;
      readonly secFetchSite: string | string[] | undefined;
    }> = [];
    const homeServer = await startHttpTestServer((req, res) => {
      homeObserved.push({
        origin: req.headers.origin,
        auth: req.headers.authorization,
        owner: req.headers[DESKTOP_BROWSER_OWNER_HEADER],
        secFetchSite: req.headers["sec-fetch-site"],
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ server: "home" }));
    });

    const dir = makeTempDir();
    const registry = createConnectionRegistry({
      statePath: path.join(dir, "state.json"),
      cookiesPath: path.join(dir, "cookies.json"),
    });
    registry.registerHome({ origin: homeServer.origin, label: "Home" });
    const connA = registry.upsertRemote({
      origin: serverA.origin,
      hostname: "127.0.0.1",
      port: serverA.port,
      fingerprint: FP_A,
      label: "Remote A",
      approved: true,
    }).connection;
    const connB = registry.upsertRemote({
      origin: serverB.origin,
      hostname: "127.0.0.1",
      port: serverB.port,
      fingerprint: FP_B,
      label: "Remote B",
      approved: true,
    }).connection;
    // Unapproved connection on serverB's port (must never hit serverB!)
    const unapproved = registry.upsertRemote({
      origin: `https://127.0.0.1:${serverB.port}`,
      hostname: "127.0.0.1",
      port: serverB.port,
      fingerprint: FP_B,
      label: "Remote B",
      approved: true,
    }).connection;
    // Separate unapproved test entry using a distinct origin/port
    const serverUnapproved = await startHttpsTestServer(CERT_B, KEY_B, FP_B, (_req, res) => {
      observedB.push("UNAPPROVED_HIT");
      res.writeHead(200);
      res.end("nope");
    });
    const unapprovedConn = registry.upsertRemote({
      origin: serverUnapproved.origin,
      hostname: "127.0.0.1",
      port: serverUnapproved.port,
      fingerprint: FP_B,
      label: "Pending",
      approved: false,
    }).connection;

    const relay = createConnectionRelay({ registry });
    cleanups.push(() => relay.dispose());

    const appHandler = createDesktopAppProtocolHandler({
      screenDistDir: dir,
      relayHandler: relay.handler,
    });

    // 1. Unknown connection -> 502 + unknown-connection
    const unknownRes = await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/does-not-exist/api/v1/contract`));
    expect(unknownRes.status).toBe(502);
    expect(unknownRes.headers.get(RELAY_ERROR_HEADER)).toBe("unknown-connection");

    // 2. Unapproved connection -> 502 + unapproved, 0 upstream hits
    const unappRes = await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/${unapprovedConn.id}/api/v1/contract`));
    expect(unappRes.status).toBe(502);
    expect(unappRes.headers.get(RELAY_ERROR_HEADER)).toBe("unapproved");
    expect(observedB).not.toContain("UNAPPROVED_HIT");

    // 3. /api/v1/join & /api/v1/join/sub blocked before relay -> 404, 0 hits
    const joinBlocked = await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/${connA.id}/api/v1/join`, { method: "POST" }));
    expect(joinBlocked.status).toBe(404);
    const joinSubBlocked = await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/${connA.id}/api/v1/join/sub`, { method: "POST" }));
    expect(joinSubBlocked.status).toBe(404);
    expect(observedA).toHaveLength(0);

    // 4. Home document relay carries loopback Origin + Sec-Fetch-Site: same-origin and NEVER attaches management lock token or owner header
    const homeRes = await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/home/api/v1/contract`));
    expect(homeRes.status).toBe(200);
    expect(homeObserved).toEqual([
      {
        origin: homeServer.origin,
        auth: undefined,
        owner: undefined,
        secFetchSite: "same-origin",
      },
    ]);

    // 5. Upstream spoofed X-Fleet-Relay-Error, Set-Cookie, CSP, and privilege-escalating headers are stripped/overwritten
    const spoofRes = await appHandler(
      new Request(`${DESKTOP_APP_ORIGIN}/s/${connA.id}/api/v1/spoof`, {
        headers: { [RELAY_REQUEST_ID_HEADER]: "req-spoof-1", Origin: DESKTOP_APP_ORIGIN, Authorization: "Bearer forged" },
      }),
    );
    expect(spoofRes.status).toBe(200);
    expect(spoofRes.headers.get(RELAY_ERROR_HEADER)).toBeNull();
    expect(spoofRes.headers.get("set-cookie")).toBeNull();
    expect(spoofRes.headers.get("content-security-policy")).toBe(RELAY_RESPONSE_CSP);
    expect(spoofRes.headers.get("content-security-policy-report-only")).toBeNull();
    expect(spoofRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(spoofRes.headers.get("referrer-policy")).toBe("no-referrer");
    expect(spoofRes.headers.get("service-worker-allowed")).toBeNull();
    expect(spoofRes.headers.get("clear-site-data")).toBeNull();
    expect(spoofRes.headers.get("refresh")).toBeNull();
    expect(spoofRes.headers.get("link")).toBeNull();
    expect(spoofRes.headers.get("content-type")).toBe("application/json");
    expect(observedA[0]).toMatchObject({
      url: "/api/v1/spoof",
      origin: serverA.origin,
      relayHeader: undefined,
      auth: undefined,
    });
    // Sandbox CSP + nosniff preserve image & attachment download responses, while forbidden Sec-Fetch-Dest is rejected
    const imgRes = await appHandler(
      new Request(`${DESKTOP_APP_ORIGIN}/s/${connA.id}/api/v1/image.png`, { headers: { "Sec-Fetch-Dest": "image" } }),
    );
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get("content-type")).toBe("image/png");
    expect(imgRes.headers.get("content-security-policy")).toBe(RELAY_RESPONSE_CSP);
    expect(imgRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await imgRes.arrayBuffer())).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const dlRes = await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/${connA.id}/api/v1/download`));
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get("content-disposition")).toBe('attachment; filename="report.bin"');
    expect(dlRes.headers.get("content-security-policy")).toBe(RELAY_RESPONSE_CSP);
    expect(await dlRes.text()).toBe("bin-payload");

    // Contract v0.50 §7 Rule 6 download exception:
    // - download=1 preserves server's Korean UTF-8 filename* and enforces attachment + sandbox + nosniff
    const koDlRes = await appHandler(
      new Request(
        `${DESKTOP_APP_ORIGIN}/s/${connA.id}/api/v1/objectives/shared/file?objectiveId=o1&path=%ED%99%88-%EB%B3%B4%EA%B3%A0%EC%84%9C.txt&download=1&mode=attachment-ko`,
      ),
    );
    expect(koDlRes.status).toBe(200);
    expect(koDlRes.headers.get("content-disposition")).toBe(
      "attachment; filename*=UTF-8''%ED%99%88-%EB%B3%B4%EA%B3%A0%EC%84%9C.txt",
    );
    expect(koDlRes.headers.get("content-security-policy")).toBe(RELAY_RESPONSE_CSP);
    expect(koDlRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await koDlRes.text()).toBe("ko-bytes");

    // - If server answers `inline` (with or without filename) on download=1, relay forces `attachment`
    //   preserving safe filename/filename* or falling back to `?path=` / contract path tail.
    const forcedNamedRes = await appHandler(
      new Request(
        `${DESKTOP_APP_ORIGIN}/s/${connA.id}/api/v1/objectives/shared/file?objectiveId=o1&path=dir%2F%ED%95%9C%EA%B8%80.html&download=1&mode=inline-with-name`,
      ),
    );
    expect(forcedNamedRes.status).toBe(200);
    expect(forcedNamedRes.headers.get("content-disposition")).toBe(
      'attachment; filename="fallback.html"; filename*=UTF-8\'\'%ED%95%9C%EA%B8%80.html',
    );
    expect(forcedNamedRes.headers.get("content-security-policy")).toBe(RELAY_RESPONSE_CSP);
    expect(forcedNamedRes.headers.get("x-content-type-options")).toBe("nosniff");

    const forcedBareRes = await appHandler(
      new Request(
        `${DESKTOP_APP_ORIGIN}/s/${connA.id}/api/v1/objectives/shared/file?objectiveId=o1&path=sub%2F%EA%B2%B0%EA%B3%BC.bin&download=1&mode=inline-bare`,
      ),
    );
    expect(forcedBareRes.status).toBe(200);
    expect(forcedBareRes.headers.get("content-disposition")).toBe(
      "attachment; filename*=UTF-8''%EA%B2%B0%EA%B3%BC.bin",
    );
    expect(forcedBareRes.headers.get("content-security-policy")).toBe(RELAY_RESPONSE_CSP);
    expect(forcedBareRes.headers.get("x-content-type-options")).toBe("nosniff");

    // - Fetch metadata download (GET + Sec-Fetch-Mode: navigate + Sec-Fetch-Dest: empty) passes and forces attachment
    const fetchMetaDlRes = await appHandler(
      new Request(
        `${DESKTOP_APP_ORIGIN}/s/${connA.id}/api/v1/objectives/shared/file?objectiveId=o1&path=meta-%ED%8C%8C%EC%9D%BC.txt&mode=no-disposition`,
        { headers: { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "empty" } },
      ),
    );
    expect(fetchMetaDlRes.status).toBe(200);
    expect(fetchMetaDlRes.headers.get("content-disposition")).toBe(
      "attachment; filename*=UTF-8''meta-%ED%8C%8C%EC%9D%BC.txt",
    );
    expect(fetchMetaDlRes.headers.get("content-security-policy")).toBe(RELAY_RESPONSE_CSP);
    expect(fetchMetaDlRes.headers.get("x-content-type-options")).toBe("nosniff");

    // - Non-download preview keeps server's `inline` disposition untouched
    const previewRes = await appHandler(
      new Request(
        `${DESKTOP_APP_ORIGIN}/s/${connA.id}/api/v1/objectives/shared/file?objectiveId=o1&path=note.txt&mode=preview`,
      ),
    );
    expect(previewRes.status).toBe(200);
    expect(previewRes.headers.get("content-disposition")).toBe("inline");

    // - Unsafe path-traversal server filename falls back to safe basename; contract path tail fallback works without ?path=
    expect(
      forceAttachmentContentDisposition('inline; filename="../../etc/passwd"', "safe-보고.txt"),
    ).toBe("attachment; filename*=UTF-8''safe-%EB%B3%B4%EA%B3%A0.txt");
    expect(extractDownloadFallbackFilename("/api/v1/files/archive.tar.gz", "?download=1")).toBe("archive.tar.gz");

    for (const badDest of ["document", "iframe", "script", "worker", "object", "style"]) {
      const blocked = await appHandler(
        new Request(`${DESKTOP_APP_ORIGIN}/s/${connA.id}/api/v1/status`, { headers: { "Sec-Fetch-Dest": badDest } }),
      );
      expect(blocked.status, `Sec-Fetch-Dest=${badDest}`).toBe(403);
      expect(blocked.headers.get("content-security-policy")).toBe(RELAY_RESPONSE_CSP);
    }
    // Non-GET or non-empty-dest navigate requests are refused with 403
    const badNavPost = await appHandler(
      new Request(`${DESKTOP_APP_ORIGIN}/s/${connA.id}/api/v1/status`, {
        method: "POST",
        headers: { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "empty" },
      }),
    );
    expect(badNavPost.status).toBe(403);
    const badNavNoDest = await appHandler(
      new Request(`${DESKTOP_APP_ORIGIN}/s/${connA.id}/api/v1/status`, {
        headers: { "Sec-Fetch-Mode": "navigate" },
      }),
    );
    expect(badNavNoDest.status).toBe(403);

    // Absorbed Set-Cookie is sent on the next request to serverA
    const nextRes = await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/${connA.id}/api/v1/status`));
    expect(nextRes.status).toBe(200);
    expect(observedA.at(-1)?.cookie).toContain(`fleet_console_session_${serverA.port}=sess-from-a`);

    // 6. Sibling port on 127.0.0.1 with different cert (serverB) works independently with zero cert-cache collision
    expect(unapproved.id).toBe(connB.id);
    const resB = await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/${connB.id}/api/v1/status`));
    expect(resB.status).toBe(200);
    expect(await resB.json()).toEqual({ server: "B" });
    expect(observedB).toEqual(["/api/v1/status"]);

    // 7. Pin mismatch on serverB's port rejects BEFORE any HTTP byte reaches serverB -> 502 pairing-needed
    const hitsBeforeMismatch = observedB.length;
    registry.upsertRemote({
      origin: serverB.origin,
      hostname: "127.0.0.1",
      port: serverB.port,
      fingerprint: FP_A, // wrong fingerprint for serverB!
      label: "Remote B",
      approved: true,
    });
    const mismatchRes = await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/${connB.id}/api/v1/status`));
    expect(mismatchRes.status).toBe(502);
    expect(mismatchRes.headers.get(RELAY_ERROR_HEADER)).toBe("pairing-needed");
    expect(observedB.length).toBe(hitsBeforeMismatch);
    // And serverA on the SAME hostname 127.0.0.1 still works (no Chromium host-wide sticky failure cache!)
    const stillOkA = await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/${connA.id}/api/v1/status`));
    expect(stillOkA.status).toBe(200);

    // 8. 401 with ANY non-empty reason (even unknown future reason) strips spoof/CSP/escalation headers, persists closed=true, and blocks subsequent calls with 0 hits
    const reclaimRes = await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/${connA.id}/api/v1/reclaim-me`));
    expect(reclaimRes.status).toBe(401);
    expect(reclaimRes.headers.get(RELAY_ERROR_HEADER)).toBeNull();
    expect(reclaimRes.headers.get("content-security-policy")).toBe(RELAY_RESPONSE_CSP);
    expect(reclaimRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(reclaimRes.headers.get("service-worker-allowed")).toBeNull();
    expect(reclaimRes.headers.get("refresh")).toBeNull();
    expect(await reclaimRes.json()).toEqual({ error: "unauthorized", reason: "operator_future_reason" });
    expect(registry.get(connA.id)?.closed).toBe(true);

    const hitsAfterClose = observedA.length;
    const blockedClosed = await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/${connA.id}/api/v1/status`));
    expect(blockedClosed.status).toBe(502);
    expect(blockedClosed.headers.get(RELAY_ERROR_HEADER)).toBe("closed");
    expect(blockedClosed.headers.get("content-security-policy")).toBe(RELAY_RESPONSE_CSP);
    expect(blockedClosed.headers.get("x-content-type-options")).toBe("nosniff");
    expect(observedA.length).toBe(hitsAfterClose);
  });

  it("streams SSE without buffering and immediately closes upstream server socket on cancelRelay", async () => {
    let serverSawClose = false;
    const sseServer = await startHttpTestServer((req, res) => {
      if (req.url === "/api/v1/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        res.write("event: tick\ndata: one\n\n");
        req.once("close", () => {
          serverSawClose = true;
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const dir = makeTempDir();
    const registry = createConnectionRegistry();
    registry.registerHome({ origin: sseServer.origin });
    const relay = createConnectionRelay({ registry });
    cleanups.push(() => relay.dispose());
    const appHandler = createDesktopAppProtocolHandler({ screenDistDir: dir, relayHandler: relay.handler });

    const response = await appHandler(
      new Request(`${DESKTOP_APP_ORIGIN}/s/home/api/v1/events`, {
        headers: { Accept: "text/event-stream", [RELAY_REQUEST_ID_HEADER]: "sse-test-1" },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(response.headers.get("content-security-policy")).toBe(RELAY_RESPONSE_CSP);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain("data: one");
    expect(sseServer.openStreams()).toBe(1);
    expect(relay.activeCount()).toBe(1);

    // Explicit cancelRelay immediately tears down upstream TCP connection
    expect(relay.cancelRelay("sse-test-1")).toBe(true);
    await vi.waitFor(() => {
      expect(serverSawClose).toBe(true);
      expect(sseServer.openStreams()).toBe(0);
      expect(relay.activeCount()).toBe(0);
    }, { timeout: 2_000 });
    await reader.cancel().catch(() => {});
  });

  it("enforces cookie generation lock in BOTH orders: stale Set-Cookie after join is discarded, same-generation Set-Cookie is applied", async () => {
    let releaseSlowReq!: () => void;
    let slowReqArrived!: () => void;
    const slowReqArrivedPromise = new Promise<void>((r) => { slowReqArrived = r; });
    const slowReqGate = new Promise<void>((r) => { releaseSlowReq = r; });

    const server = await startHttpsTestServer(CERT_A, KEY_A, FP_A, (req, res) => {
      if (req.url === "/api/v1/slow") {
        slowReqArrived();
        void slowReqGate.then(() => {
          res.writeHead(200, {
            "Content-Type": "application/json",
            "Set-Cookie": `fleet_console_session_${server.port}=STALE_FROM_SLOW_RELAY; HttpOnly; Secure`,
          });
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }
      if (req.url === "/api/v1/fast") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Set-Cookie": `fleet_console_session_${server.port}=FRESH_SAME_GEN; HttpOnly; Secure`,
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.url === "/api/v1/join") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Set-Cookie": [
            `fleet_console_session_${server.port}=FRESH_FROM_JOIN; HttpOnly; Secure`,
            `fleet_console_pairing_${server.port}=PAIR_NEW; HttpOnly; Secure`,
          ],
        });
        res.end(JSON.stringify({ access: "full" }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const registry = createConnectionRegistry();
    const remote = registry.upsertRemote({
      origin: server.origin,
      hostname: "127.0.0.1",
      port: server.port,
      fingerprint: FP_A,
      label: "Gen Test",
      approved: true,
    }).connection;
    const relay = createConnectionRelay({ registry });
    const joinExec = createConnectionJoinExecutor({
      registry,
      relay,
      confirmApproval: async () => true,
    });
    cleanups.push(() => relay.dispose());
    const appHandler = createDesktopAppProtocolHandler({ screenDistDir: makeTempDir(), relayHandler: relay.handler });

    // Order 1: relay starts at gen 0 -> join commits FRESH_FROM_JOIN (gen 1) -> slow relay returns STALE -> discarded!
    const slowPromise = appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/${remote.id}/api/v1/slow`));
    await slowReqArrivedPromise;
    expect(await joinExec.join(remote.id, "open")).toEqual({ kind: "joined", access: "full" });
    expect(registry.snapshotRequestCredentials(remote.id)?.cookieHeader).toContain("FRESH_FROM_JOIN");
    releaseSlowReq();
    const slowRes = await slowPromise;
    expect(slowRes.status).toBe(200);
    expect(registry.snapshotRequestCredentials(remote.id)?.cookieHeader).toContain("FRESH_FROM_JOIN");
    expect(registry.snapshotRequestCredentials(remote.id)?.cookieHeader).not.toContain("STALE_FROM_SLOW_RELAY");

    // Order 2: relay starts at gen 1 -> no join intervenes -> fast relay Set-Cookie IS applied!
    const fastRes = await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/${remote.id}/api/v1/fast`));
    expect(fastRes.status).toBe(200);
    expect(registry.snapshotRequestCredentials(remote.id)?.cookieHeader).toContain("FRESH_SAME_GEN");
  });

  it("enforces strict request header allowlist, omits lock token and owner headers, and stamps Sec-Fetch-Site: same-origin", async () => {
    const capturedHome: Array<Record<string, string | string[] | undefined>> = [];
    const capturedRemote: Array<Record<string, string | string[] | undefined>> = [];

    const homeServer = await startHttpTestServer((req, res) => {
      capturedHome.push({ ...req.headers });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    const remoteServer = await startHttpsTestServer(CERT_A, KEY_A, FP_A, (req, res) => {
      capturedRemote.push({ ...req.headers });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });

    const registry = createConnectionRegistry();
    registry.registerHome({ origin: homeServer.origin, label: "Home" });
    const remote = registry.upsertRemote({
      origin: remoteServer.origin,
      hostname: "127.0.0.1",
      port: remoteServer.port,
      fingerprint: FP_A,
      label: "Remote",
      approved: true,
    }).connection;

    const relay = createConnectionRelay({
      registry,
      userAgent: "FleetDesktop Electron/43.0.0",
    });
    cleanups.push(() => relay.dispose());
    const appHandler = createDesktopAppProtocolHandler({ screenDistDir: makeTempDir(), relayHandler: relay.handler });

    const hostileHeaders: Record<string, string> = {
      // Allowlisted standard headers
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "Accept-Language": "ko-KR,en;q=0.8",
      "Last-Event-ID": "evt-42",
      "If-None-Match": "\"etag-1\"",
      "If-Modified-Since": "Wed, 21 Oct 2015 07:28:00 GMT",
      Range: "bytes=0-1023",
      "Cache-Control": "no-cache",
      [ACTOR_HEADER]: AGENT_ACTOR,
      // Management, spoofing, and unlisted headers that MUST NEVER reach upstream
      Authorization: "Bearer document-forged-lock-token",
      [DESKTOP_BROWSER_OWNER_HEADER]: "forged-owner-id",
      [DESKTOP_BROWSER_VIEW_HEADER]: "forged-view-id",
      "User-Agent": DESKTOP_SCREEN_PERMISSION_REPORT_AGENT,
      Cookie: "fleet_console_session_999=forged",
      Referer: "https://evil.example/leak",
      "Sec-Fetch-Site": "cross-site",
      "Sec-Fetch-Mode": "no-cors",
      "Sec-Fetch-Dest": "empty",
      "X-Custom-Header": "must-not-pass",
      [RELAY_REQUEST_ID_HEADER]: "relay-header-audit-1",
    };

    const homeRes = await appHandler(
      new Request(`${DESKTOP_APP_ORIGIN}/s/home/api/v1/desktop/browser`, {
        method: "POST",
        headers: hostileHeaders,
        body: "{}",
      }),
    );
    expect(homeRes.status).toBe(200);

    const remoteRes = await appHandler(
      new Request(`${DESKTOP_APP_ORIGIN}/s/${remote.id}/api/v1/contract`, {
        method: "POST",
        headers: hostileHeaders,
        body: "{}",
      }),
    );
    expect(remoteRes.status).toBe(200);

    // Also verify a request with NO Sec-Fetch-Site header still arrives with Sec-Fetch-Site: same-origin.
    const bareHomeRes = await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/home/api/v1/contract`));
    expect(bareHomeRes.status).toBe(200);

    for (const [headers, expectedOrigin] of [
      [capturedHome[0]!, homeServer.origin],
      [capturedRemote[0]!, remoteServer.origin],
    ] as const) {
      // Allowlisted headers pass through
      expect(headers["content-type"]).toBe("application/json");
      expect(headers.accept).toBe("application/json, text/event-stream");
      expect(headers["accept-language"]).toBe("ko-KR,en;q=0.8");
      expect(headers["last-event-id"]).toBe("evt-42");
      expect(headers["if-none-match"]).toBe("\"etag-1\"");
      expect(headers["if-modified-since"]).toBe("Wed, 21 Oct 2015 07:28:00 GMT");
      expect(headers.range).toBe("bytes=0-1023");
      expect(headers["cache-control"]).toBe("no-cache");
      // Core refuses what only the person may do by this mark.
      expect(headers[ACTOR_HEADER.toLowerCase()]).toBe(AGENT_ACTOR);

      // Management & unlisted headers NEVER reach upstream
      expect(headers.authorization).toBeUndefined();
      expect(headers[DESKTOP_BROWSER_OWNER_HEADER]).toBeUndefined();
      expect(headers[DESKTOP_BROWSER_VIEW_HEADER]).toBeUndefined();
      expect(headers.cookie).toBeUndefined();
      expect(headers.referer).toBeUndefined();
      expect(headers["sec-fetch-mode"]).toBeUndefined();
      expect(headers["sec-fetch-dest"]).toBeUndefined();
      expect(headers["x-custom-header"]).toBeUndefined();
      expect(headers[RELAY_REQUEST_ID_HEADER.toLowerCase()]).toBeUndefined();

      // Main-controlled Origin, Sec-Fetch-Site, and User-Agent (never document-forged)
      expect(headers.origin).toBe(expectedOrigin);
      expect(headers["sec-fetch-site"]).toBe("same-origin");
      expect(headers["user-agent"]).toBe("FleetDesktop Electron/43.0.0");
    }

    expect(capturedHome[1]?.["sec-fetch-site"]).toBe("same-origin");
    expect(capturedHome[1]?.authorization).toBeUndefined();
    expect(capturedHome[1]?.[DESKTOP_BROWSER_OWNER_HEADER]).toBeUndefined();

    // Even if misconfigured with the main-only shell report UA, relay refuses to emit it.
    const reportUaRelay = createConnectionRelay({
      registry,
      userAgent: DESKTOP_SCREEN_PERMISSION_REPORT_AGENT,
    });
    cleanups.push(() => reportUaRelay.dispose());
    const reportAppHandler = createDesktopAppProtocolHandler({
      screenDistDir: makeTempDir(),
      relayHandler: reportUaRelay.handler,
    });
    const res3 = await reportAppHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/home/api/v1/contract`));
    expect(res3.status).toBe(200);
    expect(capturedHome[2]?.["user-agent"]).not.toBe(DESKTOP_SCREEN_PERMISSION_REPORT_AGENT);
    expect(capturedHome[2]?.["sec-fetch-site"]).toBe("same-origin");
  });

  it("logs OS proxy presence once per unreachable remote connection without leaking proxy address, credentials, or server origin", async () => {
    // Allocate ephemeral ports and close them immediately so TCP connect fails deterministically.
    const allocateClosedPort = async (): Promise<number> => {
      const tmp = http.createServer();
      await new Promise<void>((resolve) => tmp.listen(0, "127.0.0.1", resolve));
      const addr = tmp.address();
      if (!addr || typeof addr === "string") throw new Error("no_addr");
      const port = addr.port;
      await new Promise<void>((resolve) => tmp.close(() => resolve()));
      return port;
    };

    const closedRemotePort1 = await allocateClosedPort();
    const closedRemotePort2 = await allocateClosedPort();
    const closedHomePort = await allocateClosedPort();

    const registry = createConnectionRegistry();
    registry.registerHome({ origin: `http://127.0.0.1:${closedHomePort}`, label: "Home" });
    const remoteProxied = registry.upsertRemote({
      origin: `https://127.0.0.1:${closedRemotePort1}`,
      hostname: "127.0.0.1",
      port: closedRemotePort1,
      fingerprint: FP_A,
      label: "Corp Remote",
      approved: true,
    }).connection;
    const remoteDirect = registry.upsertRemote({
      origin: `https://127.0.0.1:${closedRemotePort2}`,
      hostname: "127.0.0.1",
      port: closedRemotePort2,
      fingerprint: FP_B,
      label: "Direct Remote",
      approved: true,
    }).connection;

    const logs: string[] = [];
    const resolveCalls: string[] = [];
    const relay = createConnectionRelay({
      registry,
      log: (line) => logs.push(line),
      resolveProxy: async (url) => {
        resolveCalls.push(url);
        if (url === remoteProxied.origin) {
          return "PROXY alice:topsecret@corp-proxy.internal:8080; DIRECT";
        }
        return "DIRECT";
      },
    });
    cleanups.push(() => relay.dispose());
    const appHandler = createDesktopAppProtocolHandler({ screenDistDir: makeTempDir(), relayHandler: relay.handler });

    // 1. Proxied remote fails 3 times -> OS proxy note logged EXACTLY ONCE, with connection id only.
    for (let i = 0; i < 3; i += 1) {
      const res = await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/${remoteProxied.id}/api/v1/contract`));
      expect(res.status).toBe(502);
      expect(res.headers.get(RELAY_ERROR_HEADER)).toBe("unreachable");
    }
    await vi.waitFor(() => {
      expect(logs).toHaveLength(1);
    }, { timeout: 2_000 });
    // One more retry after logging must not call resolveProxy or log again for the same connection.
    const res4 = await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/${remoteProxied.id}/api/v1/contract`));
    expect(res4.status).toBe(502);
    await new Promise((r) => setTimeout(r, 30));

    expect(logs).toHaveLength(1);
    expect(resolveCalls.filter((u) => u === remoteProxied.origin)).toHaveLength(1);
    const line = logs[0]!;
    expect(line).toContain(remoteProxied.id);
    expect(line.toLowerCase()).toContain("proxy");
    expect(line).not.toContain("corp-proxy");
    // The opaque connection ID can contain either port by chance.
    const withoutId = line.replace(remoteProxied.id, "[id]");
    expect(withoutId).not.toContain("8080");
    expect(line).not.toContain("alice");
    expect(line).not.toContain("topsecret");
    expect(line).not.toContain("127.0.0.1");
    expect(withoutId).not.toContain(String(closedRemotePort1));

    // 2. Direct remote ("DIRECT") emits ZERO proxy log lines.
    const directRes = await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/${remoteDirect.id}/api/v1/contract`));
    expect(directRes.status).toBe(502);
    await vi.waitFor(() => {
      expect(resolveCalls).toContain(remoteDirect.origin);
    }, { timeout: 2_000 });
    await new Promise((r) => setTimeout(r, 30));
    expect(logs).toHaveLength(1);

    // 3. Unreachable loopback home server NEVER queries resolveProxy.
    const homeRes = await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/home/api/v1/contract`));
    expect(homeRes.status).toBe(502);
    await new Promise((r) => setTimeout(r, 30));
    expect(resolveCalls).not.toContain(`http://127.0.0.1:${closedHomePort}`);
    expect(logs).toHaveLength(1);

    // 4. cancelConnection evicts proxyLoggedConnections so a torn-down connection does not retain its id (M17).
    relay.cancelConnection(remoteProxied.id);
    const resAfterCancel = await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/${remoteProxied.id}/api/v1/contract`));
    expect(resAfterCancel.status).toBe(502);
    await vi.waitFor(() => {
      expect(logs).toHaveLength(2);
    }, { timeout: 2_000 });
  });

  it("detaches AbortSignal listener on normal HTTP completion in executePinnedHttpRequest (M17)", async () => {
    const srv = await startHttpTestServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
    });
    const { executePinnedHttpRequest } = await import("../src/connection-relay.js");
    const controller = new AbortController();
    let added = 0;
    let removed = 0;
    const origAdd = controller.signal.addEventListener.bind(controller.signal);
    const origRemove = controller.signal.removeEventListener.bind(controller.signal);
    controller.signal.addEventListener = ((...args: Parameters<typeof origAdd>) => {
      if (args[0] === "abort") added += 1;
      return origAdd(...args);
    }) as typeof controller.signal.addEventListener;
    controller.signal.removeEventListener = ((...args: Parameters<typeof origRemove>) => {
      if (args[0] === "abort") removed += 1;
      return origRemove(...args);
    }) as typeof controller.signal.removeEventListener;

    const response = await executePinnedHttpRequest({
      origin: srv.origin,
      expectedFingerprint: null,
      method: "GET",
      pathWithSearch: "/api/v1/ping",
      headers: {},
      body: null,
      signal: controller.signal,
    });
    const chunks: Buffer[] = [];
    for await (const chunk of response.stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    expect(Buffer.concat(chunks).toString("utf8")).toBe("ok");
    await vi.waitFor(() => {
      expect(added).toBe(1);
      expect(removed).toBeGreaterThanOrEqual(1);
    });
  });
});

describe("join executor serialization, reopen no-piggyback, mid-join closed, closed gate, budget, and remote approval", () => {
  it("serializes joins per server, prevents reopen piggybacking, rejects non-reopen finishing after closed, and enforces closed gate & budget", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    let joinCalls = 0;
    let releaseFirstJoin!: () => void;
    let firstJoinArrived!: () => void;
    const firstJoinArrivedPromise = new Promise<void>((r) => { firstJoinArrived = r; });
    const firstJoinGate = new Promise<void>((r) => { releaseFirstJoin = r; });

    const server = await startHttpsTestServer(CERT_A, KEY_A, FP_A, (req, res) => {
      if (req.url === "/api/v1/join") {
        joinCalls += 1;
        const callNum = joinCalls;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const respond = (): void => {
          inFlight -= 1;
          res.writeHead(200, {
            "Content-Type": "application/json",
            "Set-Cookie": `fleet_console_session_${server.port}=sess-${callNum}; HttpOnly; Secure`,
          });
          res.end(JSON.stringify({ access: "full" }));
        };
        if (callNum === 1) {
          firstJoinArrived();
          void firstJoinGate.then(respond);
        } else {
          respond();
        }
        return;
      }
      if (req.url === "/api/v1/contract") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    let clockMs = 100_000;
    const registry = createConnectionRegistry();
    const remote = registry.upsertRemote({
      origin: server.origin,
      hostname: "127.0.0.1",
      port: server.port,
      fingerprint: FP_A,
      label: "Queue Test",
      approved: true,
    }).connection;
    const relay = createConnectionRelay({ registry });
    const joinExec = createConnectionJoinExecutor({
      registry,
      relay,
      confirmApproval: async () => true,
      joinBudget: { capacity: 3, refillPerSecond: 0.1 },
      now: () => clockMs,
    });
    cleanups.push(() => relay.dispose());
    const appHandler = createDesktopAppProtocolHandler({ screenDistDir: makeTempDir(), relayHandler: relay.handler });

    // Scenario A: `open` is in-flight -> mid-join `closed` arrives -> `reopen` queued behind `open`!
    // Expect:
    //  - maxInFlight === 1 (strict serialization)
    //  - `open` returns { kind: "ended", reason: "closed" } (NOT joined!)
    //  - `reopen` does NOT piggyback; executes call #2 on server, clears closed atomically before resolving joined!
    const openPromise = joinExec.join(remote.id, "open");
    await firstJoinArrivedPromise;
    expect(joinExec.setClosed(remote.id, true)).toEqual({ ok: true });
    expect(() => joinExec.setClosed(remote.id, false)).toThrow("bridge_rejected:invalid_args");
    const reopenPromise = joinExec.join(remote.id, "reopen");
    releaseFirstJoin();

    expect(await openPromise).toEqual({ kind: "ended", reason: "closed" });
    expect(await reopenPromise).toEqual({ kind: "joined", access: "full" });
    expect(joinCalls).toBe(2);
    expect(maxInFlight).toBe(1);
    expect(registry.get(remote.id)?.closed).toBe(false);
    // Immediately following contract request succeeds because closed was lifted before reopen resolved!
    const contractRes = await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/${remote.id}/api/v1/contract`));
    expect(contractRes.status).toBe(200);

    // Scenario B: While closed=true, session-lost and open NEVER contact server and return ended(reason: "closed")
    joinExec.setClosed(remote.id, true);
    const callsBeforeClosed = joinCalls;
    expect(await joinExec.join(remote.id, "session-lost")).toEqual({ kind: "ended", reason: "closed" });
    expect(await joinExec.join(remote.id, "open")).toEqual({ kind: "ended", reason: "closed" });
    expect(joinCalls).toBe(callsBeforeClosed);

    // Scenario C: Per-server join budget (capacity 3 -> 2 used above, 3rd succeeds, 4th returns unreachable + retryAfterMs with 0 server hits)
    expect(await joinExec.join(remote.id, "reopen")).toEqual({ kind: "joined", access: "full" });
    expect(joinCalls).toBe(3);
    const limited = await joinExec.join(remote.id, "open");
    expect(limited.kind).toBe("unreachable");
    if (limited.kind === "unreachable") {
      expect(limited.retryAfterMs).toBeGreaterThanOrEqual(1_000);
    }
    expect(joinCalls).toBe(3);

    clockMs += 15_000; // refills > 1 token
    expect(await joinExec.join(remote.id, "open")).toEqual({ kind: "joined", access: "full" });
    expect(joinCalls).toBe(4);
  });

  it("gates remote add behind fingerprint check + native approval (0 HTTP requests before approval), preserves id on re-pair, and cleans c:<id>: on forget", async () => {
    let httpHits = 0;
    const server = await startHttpsTestServer(CERT_A, KEY_A, FP_A, (req, res) => {
      httpHits += 1;
      if (req.url === "/api/v1/join" && req.method === "POST") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Set-Cookie": [
            `fleet_console_session_${server.port}=SESS_ADD; HttpOnly; Secure`,
            `fleet_console_pairing_${server.port}=PAIR_ADD; HttpOnly; Secure`,
          ],
        });
        res.end(JSON.stringify({ access: "monitoring" }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const link = encodeAccessLink({
      endpoint: server.origin,
      token: VALID_GRANT_TOKEN,
      fingerprint: FP_A,
      label: "Lab Server",
    });

    const registry = createConnectionRegistry();
    const removedPrefixes: string[] = [];
    let allowApproval = false;
    const joinExec = createConnectionJoinExecutor({
      registry,
      confirmApproval: async () => allowApproval,
      onRemoveStoragePrefix: (prefix) => removedPrefixes.push(prefix),
    });

    // 1. User cancels native approval dialog -> ZERO HTTP requests sent to server!
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "approval_canceled" });
    expect(httpHits).toBe(0);
    expect(registry.listProjections()).toEqual([]);

    // 2. Wrong fingerprint in access link -> rejected before dialog & ZERO HTTP requests!
    const badFpLink = encodeAccessLink({
      endpoint: server.origin,
      token: VALID_GRANT_TOKEN,
      fingerprint: FP_B,
      label: "Impostor",
    });
    allowApproval = true;
    expect(await joinExec.add(badFpLink)).toEqual({ ok: false, reason: "pin_mismatch" });
    expect(httpHits).toBe(0);

    // 3. Approved valid link -> tokenized join runs, returns opaque id only (no extra fields)
    const added = await joinExec.add(link);
    expect(added.ok).toBe(true);
    if (!added.ok) throw new Error("expected ok");
    expect(Object.keys(added).sort()).toEqual(["id", "ok"]);
    expect(httpHits).toBe(1);
    expect(registry.get(added.id)?.approved).toBe(true);

    // 4. Mark closed, then re-pair same origin -> preserves EXACT same id, clears closed, marks repaired: true
    joinExec.setClosed(added.id, true);
    expect(registry.get(added.id)?.closed).toBe(true);
    const repaired = await joinExec.add(link);
    expect(repaired).toEqual({ ok: true, id: added.id, repaired: true });
    expect(registry.get(added.id)?.closed).toBe(false);

    // 5. Rename & forget (forget triggers c:<id>: prefix cleanup and blocks home)
    await joinExec.rename(added.id, "Renamed Lab");
    expect(registry.get(added.id)?.label).toBe("Renamed Lab");
    await joinExec.forget(added.id);
    expect(registry.get(added.id)).toBeNull();
    expect(removedPrefixes).toEqual([`c:${added.id}:`]);

    registry.registerHome({ origin: "http://127.0.0.1:4173" });
    await expect(joinExec.forget(HOME_CONNECTION_ID)).rejects.toThrow("bridge_rejected:invalid_args");
  });

  it("sends zero application-data bytes to a TLS server presenting a mismatched certificate (relay and join)", async () => {
    let receivedAppBytes = 0;
    const rawTls = tls.createServer({ cert: CERT_B, key: KEY_B }, (socket) => {
      socket.on("data", (chunk: Buffer) => {
        receivedAppBytes += chunk.byteLength;
      });
    });
    await new Promise<void>((resolve) => rawTls.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => rawTls.close(() => resolve())));
    const addr = rawTls.address();
    if (!addr || typeof addr === "string") throw new Error("no_addr");

    const registry = createConnectionRegistry();
    const remote = registry.upsertRemote({
      origin: `https://127.0.0.1:${addr.port}`,
      hostname: "127.0.0.1",
      port: addr.port,
      fingerprint: FP_A, // mismatch against CERT_B!
      label: "Impostor TLS",
      approved: true,
    }).connection;
    await registry.seedCookiesIfEmpty(remote.id, [
      { name: `fleet_console_session_${addr.port}`, value: "TOP_SECRET_MUST_NOT_LEAVE" },
    ]);

    const relay = createConnectionRelay({ registry });
    cleanups.push(() => relay.dispose());
    const appHandler = createDesktopAppProtocolHandler({ screenDistDir: makeTempDir(), relayHandler: relay.handler });
    const joinExec = createConnectionJoinExecutor({ registry, relay, confirmApproval: async () => true });

    const relayRes = await appHandler(
      new Request(`${DESKTOP_APP_ORIGIN}/s/${remote.id}/api/v1/contract`, {
        method: "POST",
        body: "SENSITIVE_UPLOAD_PAYLOAD",
      }),
    );
    expect(relayRes.status).toBe(502);
    expect(relayRes.headers.get(RELAY_ERROR_HEADER)).toBe("pairing-needed");

    const joinRes = await joinExec.join(remote.id, "open");
    expect(joinRes).toEqual({ kind: "pairing-needed" });

    // Give the raw TLS server a tick to flush any buffered bytes if anything leaked.
    await new Promise((r) => setTimeout(r, 50));
    expect(receivedAppBytes).toBe(0);
  });

  it("streams large uploads with accurate Host and Content-Length headers", async () => {
    const received: Array<{ readonly host: string | undefined; readonly contentLength: string | undefined; readonly size: number; readonly sample: string }> = [];
    const server = await startHttpsTestServer(CERT_A, KEY_A, FP_A, (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        received.push({
          host: req.headers.host,
          contentLength: req.headers["content-length"],
          size: body.byteLength,
          sample: body.subarray(0, 16).toString("utf8") + ":" + body.subarray(-16).toString("utf8"),
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ receivedBytes: body.byteLength }));
      });
    });

    const registry = createConnectionRegistry();
    const remote = registry.upsertRemote({
      origin: server.origin,
      hostname: "127.0.0.1",
      port: server.port,
      fingerprint: FP_A,
      label: "Upload Server",
      approved: true,
    }).connection;
    const relay = createConnectionRelay({ registry });
    cleanups.push(() => relay.dispose());
    const appHandler = createDesktopAppProtocolHandler({ screenDistDir: makeTempDir(), relayHandler: relay.handler });

    const totalSize = 512 * 1024;
    const payload = Buffer.alloc(totalSize, "A");
    payload.write("START_CHUNK_DATA", 0, "utf8");
    payload.write("END_OF_UPLOAD_!!", totalSize - 16, "utf8");

    // 1. Streaming upload with explicit Content-Length
    let offset = 0;
    const chunkSize = 32 * 1024;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= payload.byteLength) {
          controller.close();
          return;
        }
        const slice = payload.subarray(offset, Math.min(offset + chunkSize, payload.byteLength));
        offset += slice.byteLength;
        controller.enqueue(new Uint8Array(slice));
      },
    });
    const reqInit: RequestInit & { duplex: "half" } = {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(totalSize),
        Host: "spoofed.evil:9999",
      },
      body: stream,
      duplex: "half",
    };
    const res = await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/${remote.id}/api/v1/upload`, reqInit));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ receivedBytes: totalSize });
    expect(received[0]).toEqual({
      host: `127.0.0.1:${server.port}`,
      contentLength: String(totalSize),
      size: totalSize,
      sample: "START_CHUNK_DATA:END_OF_UPLOAD_!!",
    });
  });

  it("aborts a stalled in-flight join immediately on forget() and on re-pair add() while preserving queue order", async () => {
    let joinAttempt = 0;
    let firstJoinStarted!: () => void;
    const firstJoinStartedPromise = new Promise<void>((r) => { firstJoinStarted = r; });
    let thirdJoinStarted!: () => void;
    const thirdJoinStartedPromise = new Promise<void>((r) => { thirdJoinStarted = r; });

    const order: string[] = [];
    const server = await startHttpsTestServer(CERT_A, KEY_A, FP_A, (req, res) => {
      if (req.url === "/api/v1/join") {
        joinAttempt += 1;
        const attempt = joinAttempt;
        let bodyText = "";
        req.on("data", (c: Buffer) => { bodyText += c.toString("utf8"); });
        req.on("end", () => {
          const parsed = JSON.parse(bodyText || "{}") as { token?: string };
          if (!parsed.token && attempt === 1) {
            // Stall forever until aborted by re-pair!
            order.push("stall-1-start");
            firstJoinStarted();
            req.once("close", () => order.push("stall-1-aborted"));
            return;
          }
          if (parsed.token) {
            // Tokenized re-pair succeeds immediately!
            order.push("repair-join-ok");
            res.writeHead(200, {
              "Content-Type": "application/json",
              "Set-Cookie": `fleet_console_session_${server.port}=REPAIRED_SESS; HttpOnly; Secure`,
            });
            res.end(JSON.stringify({ access: "full" }));
            return;
          }
          // Stall forever until aborted by forget()!
          order.push("stall-2-start");
          thirdJoinStarted();
          req.once("close", () => order.push("stall-2-aborted"));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const registry = createConnectionRegistry();
    const remote = registry.upsertRemote({
      origin: server.origin,
      hostname: "127.0.0.1",
      port: server.port,
      fingerprint: FP_A,
      label: "Slow Server",
      approved: true,
    }).connection;
    const relay = createConnectionRelay({ registry });
    cleanups.push(() => relay.dispose());

    const joinExec = createConnectionJoinExecutor({
      registry,
      relay,
      confirmApproval: async () => true,
      joinTimeoutMs: 15_000,
    });

    // 1. Stalled join interrupted by re-pair add()
    const stalled1 = joinExec.join(remote.id, "open");
    await firstJoinStartedPromise;

    const rePairLink = encodeAccessLink({
      endpoint: server.origin,
      token: VALID_GRANT_TOKEN,
      fingerprint: FP_A,
      label: "Slow Server",
    });
    const t0 = Date.now();
    const repairResult = await joinExec.add(rePairLink);
    const repairElapsedMs = Date.now() - t0;
    const stalled1Result = await stalled1;

    expect(repairResult).toEqual({ ok: true, id: remote.id, repaired: true });
    expect(stalled1Result).toEqual({ kind: "unreachable", retryAfterMs: null });
    expect(repairElapsedMs).toBeLessThan(2_000);
    // Strict queue order preserved: stall-1 aborted before repair-join-ok committed!
    expect(order.indexOf("stall-1-start")).toBe(0);
    expect(order.indexOf("repair-join-ok")).toBeGreaterThan(0);

    // 2. Stalled join interrupted by forget()
    const stalled2 = joinExec.join(remote.id, "open");
    await thirdJoinStartedPromise;
    const t1 = Date.now();
    await joinExec.forget(remote.id);
    const stalled2Result = await stalled2;
    const forgetElapsedMs = Date.now() - t1;

    expect(stalled2Result).toEqual({ kind: "unreachable", retryAfterMs: null });
    expect(forgetElapsedMs).toBeLessThan(2_000);
    expect(registry.get(remote.id)).toBeNull();
  });

  it("sends the old pairing cookie on re-pair ONLY when the fingerprint matches, and returns paired_device_limit on 409", async () => {
    const cookiesSeenA: Array<string | undefined> = [];
    const serverA = await startHttpsTestServer(CERT_A, KEY_A, FP_A, (req, res) => {
      if (req.url === "/api/v1/join" && req.method === "POST") {
        cookiesSeenA.push(req.headers.cookie);
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Set-Cookie": [
            `fleet_console_pairing_${serverA.port}=PAIR_IDENTITY_A; HttpOnly; Secure`,
            `fleet_console_session_${serverA.port}=SESS_IDENTITY_A; HttpOnly; Secure`,
          ],
        });
        res.end(JSON.stringify({ access: "full" }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const cookiesSeenB: Array<string | undefined> = [];
    let returnDeviceLimit = true;
    const serverB = await startHttpsTestServer(CERT_B, KEY_B, FP_B, (req, res) => {
      if (req.url === "/api/v1/join" && req.method === "POST") {
        cookiesSeenB.push(req.headers.cookie);
        if (returnDeviceLimit) {
          res.writeHead(409, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "paired_device_limit" }));
          return;
        }
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Set-Cookie": `fleet_console_session_${serverB.port}=SESS_IDENTITY_B; HttpOnly; Secure`,
        });
        res.end(JSON.stringify({ access: "full" }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const registry = createConnectionRegistry();
    const joinExec = createConnectionJoinExecutor({
      registry,
      confirmApproval: async () => true,
    });

    // 1. Initial pair on serverA -> re-pair with SAME fingerprint FP_A includes old pairing cookie!
    const linkA = encodeAccessLink({
      endpoint: serverA.origin,
      token: VALID_GRANT_TOKEN,
      fingerprint: FP_A,
      label: "Same Identity",
    });
    const firstA = await joinExec.add(linkA);
    expect(firstA.ok).toBe(true);
    if (!firstA.ok) throw new Error("expected ok");
    expect(cookiesSeenA[0]).toBeUndefined();

    const repairSameFp = await joinExec.add(linkA);
    expect(repairSameFp).toEqual({ ok: true, id: firstA.id, repaired: true });
    expect(cookiesSeenA[1]).toContain(`fleet_console_pairing_${serverA.port}=PAIR_IDENTITY_A`);

    // 2. Existing entry on serverB's origin has OLD fingerprint FP_A + OLD cookie PAIR_FROM_OLD_IDENTITY.
    //    Re-pairing with DIFFERENT fingerprint FP_B must NOT send the old cookie!
    const oldIdentity = registry.upsertRemote({
      origin: serverB.origin,
      hostname: "127.0.0.1",
      port: serverB.port,
      fingerprint: FP_A,
      label: "Rotated Server",
      approved: true,
    }).connection;
    await registry.seedCookiesIfEmpty(oldIdentity.id, [
      { name: `fleet_console_pairing_${serverB.port}`, value: "PAIR_FROM_OLD_IDENTITY" },
    ]);

    const linkNewFp = encodeAccessLink({
      endpoint: serverB.origin,
      token: VALID_GRANT_TOKEN,
      fingerprint: FP_B,
      label: "Rotated Server",
    });

    // 2a. Server returns 409 paired_device_limit -> old cookie NOT leaked, returns paired_device_limit, old entry preserved!
    const limitRes = await joinExec.add(linkNewFp);
    expect(limitRes).toEqual({ ok: false, reason: "paired_device_limit" });
    expect(cookiesSeenB[0]).toBeUndefined();
    expect(registry.get(oldIdentity.id)?.fingerprint).toBe(FP_A);
    expect(registry.snapshotRequestCredentials(oldIdentity.id)?.cookieHeader).toContain("PAIR_FROM_OLD_IDENTITY");

    // 2b. After user clears an old device on server settings, retry succeeds -> still NO old cookie sent, and old cookies cleared!
    returnDeviceLimit = false;
    const okNewFp = await joinExec.add(linkNewFp);
    expect(okNewFp).toEqual({ ok: true, id: oldIdentity.id, repaired: true });
    expect(cookiesSeenB[1]).toBeUndefined();
    expect(registry.get(oldIdentity.id)?.fingerprint).toBe(FP_B);
    const finalCookies = registry.snapshotRequestCredentials(oldIdentity.id)?.cookieHeader ?? "";
    expect(finalCookies).toContain(`fleet_console_session_${serverB.port}=SESS_IDENTITY_B`);
    expect(finalCookies).not.toContain("PAIR_FROM_OLD_IDENTITY");
  });

  it("maps every add() failure branch to the 12-code ServerAddResult table with retryAfterMs and atomic rollback", async () => {
    let responder: (req: http.IncomingMessage, res: http.ServerResponse) => void = (_req, res) => {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Set-Cookie": `fleet_console_session_${server.port}=SESS_OK; HttpOnly; Secure`,
      });
      res.end(JSON.stringify({ access: "full" }));
    };
    const server = await startHttpsTestServer(CERT_A, KEY_A, FP_A, (req, res) => responder(req, res));

    const dir = makeTempDir();
    const statePath = path.join(dir, "state.json");
    const cookiesPath = path.join(dir, "cookies.json");
    let failWriteTarget: "none" | "state" | "cookies" = "none";

    const registry = createConnectionRegistry({
      statePath,
      cookiesPath,
      fileSystem: {
        existsSync: (p) => fs.existsSync(p),
        readFileSync: (p, enc) => fs.readFileSync(p, enc),
        mkdirSync: (p, opts) => fs.mkdirSync(p, opts),
        writeFileSync: (p, content, enc) => {
          if (failWriteTarget === "state" && p.startsWith(statePath)) throw new Error("EACCES_STATE");
          if (failWriteTarget === "cookies" && p.startsWith(cookiesPath)) throw new Error("ENOSPC_COOKIES");
          fs.writeFileSync(p, content, enc);
        },
        renameSync: (o, n) => fs.renameSync(o, n),
      },
    });
    // Seed an existing entry on another port so we can verify neither registry list nor cookies mutate on any failure.
    const baseline = registry.upsertRemote({
      origin: "https://127.0.0.1:49999",
      hostname: "127.0.0.1",
      port: 49999,
      fingerprint: FP_B,
      label: "Baseline",
      approved: true,
    }).connection;
    await registry.seedCookiesIfEmpty(baseline.id, [
      { name: "fleet_console_pairing_49999", value: "BASELINE_COOKIE" },
    ]);
    const snapshotBefore = () => ({
      projections: registry.listProjections(),
      baselineCookie: registry.snapshotRequestCredentials(baseline.id)?.cookieHeader,
      serverEntry: registry.findByOrigin(server.origin),
    });
    const initialSnap = snapshotBefore();

    const link = encodeAccessLink({
      endpoint: server.origin,
      token: VALID_GRANT_TOKEN,
      fingerprint: FP_A,
      label: "Target",
    });

    // Helper for fixed-clock join executor
    let confirmError: Error | null = null;
    let sendJoinOverride: (() => Promise<never>) | null = null;
    let approve = true;
    let selfOriginToBlock: string | null = null;
    const joinExec = createConnectionJoinExecutor({
      registry,
      isSelfOrigin: (target) => target.origin === selfOriginToBlock,
      confirmIdentity: async () => {
        if (confirmError) throw confirmError;
      },
      confirmApproval: async () => approve,
      sendJoinRequest: async (opts) => {
        if (sendJoinOverride) return sendJoinOverride();
        const { executePinnedHttpRequest } = await import("../src/connection-relay.js");
        return executePinnedHttpRequest(opts);
      },
      now: () => 1_700_000_000_000,
    });

    // 1. pairing_target_invalid
    expect(await joinExec.add("not-a-valid-link")).toEqual({ ok: false, reason: "pairing_target_invalid" });

    // 2. remote_host_is_self (link points back to this Desktop's own home console remote listener)
    selfOriginToBlock = server.origin;
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "remote_host_is_self" });
    selfOriginToBlock = null;

    // 3. confirmIdentity failures: pin_mismatch & unreachable
    confirmError = new Error("remote_link_fingerprint_mismatch");
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "pin_mismatch" });
    confirmError = new Error("ECONNREFUSED");
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "unreachable" });
    confirmError = null;

    // 4. approval_canceled
    approve = false;
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "approval_canceled" });
    approve = true;

    // 5. sendJoinRequest failures: RelayPinMismatchError -> pin_mismatch, network error -> unreachable
    sendJoinOverride = async () => { throw new RelayPinMismatchError(); };
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "pin_mismatch" });
    sendJoinOverride = async () => { throw new Error("socket hang up"); };
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "unreachable" });
    sendJoinOverride = null;

    // 6. 401 -> remote_link_rejected
    responder = (_req, res) => { res.writeHead(401); res.end(JSON.stringify({ error: "unauthorized" })); };
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "remote_link_rejected" });

    // 7. 403 -> host_mismatch
    responder = (_req, res) => { res.writeHead(403); res.end(JSON.stringify({ error: "forbidden" })); };
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "host_mismatch" });

    // 8. 409 paired_device_limit -> paired_device_limit; any other/missing 409 -> unreachable (NEVER forwards server text!)
    responder = (_req, res) => { res.writeHead(409); res.end(JSON.stringify({ error: "paired_device_limit" })); };
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "paired_device_limit" });
    responder = (_req, res) => { res.writeHead(409); res.end(JSON.stringify({ error: "attacker_arbitrary_string" })); };
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "unreachable" });
    responder = (_req, res) => { res.writeHead(409); res.end("{}"); };
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "unreachable" });

    // 9. 429 -> too_many_attempts (with and without Retry-After)
    responder = (_req, res) => {
      res.writeHead(429, { "Retry-After": "12" });
      res.end(JSON.stringify({ error: "too_many_attempts" }));
    };
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "too_many_attempts", retryAfterMs: 12_000 });
    responder = (_req, res) => {
      res.writeHead(429, { "Retry-After": "not-a-date" });
      res.end(JSON.stringify({ error: "too_many_attempts" }));
    };
    const res429NoRetry = await joinExec.add(link);
    expect(res429NoRetry).toEqual({ ok: false, reason: "too_many_attempts" });
    expect("retryAfterMs" in res429NoRetry).toBe(false);

    // 10. 503 -> busy (with and without Retry-After)
    responder = (_req, res) => {
      res.writeHead(503, { "Retry-After": "5" });
      res.end(JSON.stringify({ error: "busy" }));
    };
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "busy", retryAfterMs: 5_000 });
    responder = (_req, res) => {
      res.writeHead(503);
      res.end(JSON.stringify({ error: "busy" }));
    };
    const res503NoRetry = await joinExec.add(link);
    expect(res503NoRetry).toEqual({ ok: false, reason: "busy" });
    expect("retryAfterMs" in res503NoRetry).toBe(false);

    // 11. Other non-2xx (500) & out-of-contract 200 body -> unreachable
    responder = (_req, res) => { res.writeHead(500); res.end("internal error"); };
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "unreachable" });
    responder = (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html", "Set-Cookie": `fleet_console_session_${server.port}=X; HttpOnly; Secure` });
      res.end("<html>not json</html>");
    };
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "unreachable" });
    responder = (_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": `fleet_console_session_${server.port}=X; HttpOnly; Secure` });
      res.end(JSON.stringify({ access: "admin" }));
    };
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "unreachable" });

    // 12. Cookie policy failures -> remote_link_cookie_failed (no cookies, Domain=, wrong port, missing Secure)
    responder = (_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ access: "full" }));
    };
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "remote_link_cookie_failed" });
    responder = (_req, res) => {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Set-Cookie": `fleet_console_session_${server.port}=BAD; Domain=127.0.0.1; HttpOnly; Secure`,
      });
      res.end(JSON.stringify({ access: "full" }));
    };
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "remote_link_cookie_failed" });
    responder = (_req, res) => {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Set-Cookie": `fleet_console_session_${server.port + 1}=BAD; HttpOnly; Secure`,
      });
      res.end(JSON.stringify({ access: "full" }));
    };
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "remote_link_cookie_failed" });
    responder = (_req, res) => {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Set-Cookie": `fleet_console_session_${server.port}=BAD; HttpOnly`,
      });
      res.end(JSON.stringify({ access: "full" }));
    };
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "remote_link_cookie_failed" });

    // 13. Persistence failures (state write fails, OR cookies write fails after state write) -> remote_target_persist_failed + FULL ROLLBACK
    responder = (_req, res) => {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Set-Cookie": `fleet_console_session_${server.port}=SESS_OK; HttpOnly; Secure`,
      });
      res.end(JSON.stringify({ access: "full" }));
    };
    failWriteTarget = "state";
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "remote_target_persist_failed" });
    expect(registry.findByOrigin(server.origin)).toBeNull();

    failWriteTarget = "cookies";
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "remote_target_persist_failed" });
    expect(registry.findByOrigin(server.origin)).toBeNull();
    // State file on disk was also rolled back so restart won't see a half-registered entry!
    const reloadedRegistry = createConnectionRegistry({ statePath, cookiesPath });
    expect(reloadedRegistry.findByOrigin(server.origin)).toBeNull();

    // After ALL 13 failure categories, registry list and baseline cookies are 100% untouched!
    expect(snapshotBefore().projections).toEqual(
      expect.arrayContaining(initialSnap.projections as unknown[]),
    );
    expect(snapshotBefore().serverEntry).toBeNull();
    expect(snapshotBefore().baselineCookie).toBe(initialSnap.baselineCookie);

    // 14. Re-pair rollback: seed target with old fingerprint+cookie, fail cookies write -> old fingerprint & old cookie remain intact!
    failWriteTarget = "none";
    const created = await joinExec.add(link);
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error("expected ok");
    const cookieBeforeFailedRepair = registry.snapshotRequestCredentials(created.id)?.cookieHeader;
    expect(cookieBeforeFailedRepair).toContain("SESS_OK");

    responder = (_req, res) => {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Set-Cookie": `fleet_console_session_${server.port}=SESS_SHOULD_ROLLBACK; HttpOnly; Secure`,
      });
      res.end(JSON.stringify({ access: "full" }));
    };
    failWriteTarget = "cookies";
    expect(await joinExec.add(link)).toEqual({ ok: false, reason: "remote_target_persist_failed" });
    expect(registry.snapshotRequestCredentials(created.id)?.cookieHeader).toBe(cookieBeforeFailedRepair);
  });

  it("handles OS external access links (onExternalAdd) with identical native approval, home remote self-origin check (0 hits), pre-ready queueing, and connections.changed-before-externalAdd ordering", async () => {
    // 1. Real HTTPS listener acting as THIS Desktop's home server's remote listener (must receive 0 HTTP hits!)
    let homeRemoteHits = 0;
    const homeRemoteServer = await startHttpsTestServer(CERT_B, KEY_B, FP_B, (_req, res) => {
      homeRemoteHits += 1;
      res.writeHead(200);
      res.end();
    });
    // Loopback home HTTP server exposing GET /api/v1/access-links with homeRemoteServer.origin
    const homeLoopbackServer = await startHttpTestServer((req, res) => {
      if (req.url === "/api/v1/access-links" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          listener: {
            listening: true,
            origin: homeRemoteServer.origin,
            lastError: null,
          },
          fingerprint: FP_B,
        }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    // 2. Real third-party remote HTTPS server
    let remoteHits = 0;
    const remoteServer = await startHttpsTestServer(CERT_A, KEY_A, FP_A, (req, res) => {
      remoteHits += 1;
      if (req.url === "/api/v1/join" && req.method === "POST") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Set-Cookie": [
            `fleet_console_session_${remoteServer.port}=EXT_SESS_1; HttpOnly; Secure`,
            `fleet_console_pairing_${remoteServer.port}=EXT_PAIR_1; HttpOnly; Secure`,
          ],
        });
        res.end(JSON.stringify({ access: "full" }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const registry = createConnectionRegistry();
    registry.registerHome({ origin: homeLoopbackServer.origin, label: "Home" });

    // Track exact main->document IPC event order: connections.changed vs connections.externalAdd
    const timeline: Array<
      | { readonly kind: "changed"; readonly ids: readonly string[] }
      | { readonly kind: "externalAdd"; readonly result: ExternalAddResult; readonly idsInRegistry: readonly string[] }
    > = [];
    const unsubReg = registry.subscribe(() => {
      timeline.push({ kind: "changed", ids: registry.listProjections().map((p) => p.id) });
    });
    cleanups.push(unsubReg);

    const approvalPrompts: RemoteApprovalPrompt[] = [];
    let approveDialog = false;
    const joinExec = createConnectionJoinExecutor({
      registry,
      // Real main-process self-origin checker querying home loopback GET /api/v1/access-links!
      isSelfOrigin: createHomeSelfOriginChecker(() => registry.get(HOME_CONNECTION_ID)?.origin ?? null),
      confirmApproval: async (prompt) => {
        approvalPrompts.push(prompt);
        return approveDialog;
      },
    });

    const emitted: ExternalAddResult[] = [];
    const coordinator = createExternalAccessLinkCoordinator({
      joinExecutor: joinExec,
      emitExternalAdd: (result) => {
        emitted.push(result);
        timeline.push({
          kind: "externalAdd",
          result,
          idsInRegistry: registry.listProjections().map((p) => p.id),
        });
      },
    });

    const homeSelfLink = encodeAccessLink({
      endpoint: homeRemoteServer.origin,
      token: VALID_GRANT_TOKEN,
      fingerprint: FP_B,
      label: "My Own Home",
    });
    const remoteLink = encodeAccessLink({
      endpoint: remoteServer.origin,
      token: VALID_GRANT_TOKEN,
      fingerprint: FP_A,
      label: "Lab Remote",
    });

    // A. Home remote listener link via real createHomeSelfOriginChecker -> remote_host_is_self, 0 hits to homeRemoteServer, 0 approval dialogs!
    expect(await joinExec.add(homeSelfLink)).toEqual({ ok: false, reason: "remote_host_is_self" });
    expect(homeRemoteHits).toBe(0);
    expect(approvalPrompts).toHaveLength(0);

    // A2. Different LAN IP / host / port, SAME home remote fingerprint -> STILL remote_host_is_self, 0 hits, 0 dialogs!
    let altInterfaceHits = 0;
    const altInterfaceServer = await startHttpsTestServer(CERT_B, KEY_B, FP_B, (_req, res) => {
      altInterfaceHits += 1;
      res.writeHead(200);
      res.end();
    });
    const diffAddressSameFpLink = encodeAccessLink({
      endpoint: altInterfaceServer.origin,
      token: VALID_GRANT_TOKEN,
      fingerprint: FP_B.toLowerCase(), // lowercase to verify normalization
      label: "Same Home via Another LAN IP",
    });
    expect(await joinExec.add(diffAddressSameFpLink)).toEqual({ ok: false, reason: "remote_host_is_self" });
    expect(altInterfaceHits).toBe(0);
    expect(approvalPrompts).toHaveLength(0);

    // B. Links arriving before document ready stay queued (0 dialogs, 0 HTTP hits) until markDocumentReady()!
    coordinator.enqueue("not-a-fleet-link");
    coordinator.enqueue(remoteLink);
    await new Promise((r) => setTimeout(r, 30));
    expect(approvalPrompts).toHaveLength(0);
    expect(remoteHits).toBe(0);
    expect(emitted).toEqual([]);

    // C. Document becomes ready -> queued links run via identical native approval dialog; cancel produces 0 HTTP hits & approval_canceled!
    coordinator.markDocumentReady();
    await coordinator.whenIdle();
    expect(approvalPrompts).toHaveLength(1);
    expect(approvalPrompts[0]).toMatchObject({
      hostname: "127.0.0.1",
      port: remoteServer.port,
      fingerprint: FP_A,
      repairing: false,
    });
    expect(remoteHits).toBe(0);
    expect(emitted).toEqual([
      { ok: false, reason: "pairing_target_invalid" },
      { ok: false, reason: "approval_canceled" },
    ]);

    // D. Identical consecutive failures emit twice in order (still 0 HTTP hits on cancel).
    coordinator.enqueue(remoteLink);
    await coordinator.whenIdle();
    expect(remoteHits).toBe(0);
    expect(emitted).toEqual([
      { ok: false, reason: "pairing_target_invalid" },
      { ok: false, reason: "approval_canceled" },
      { ok: false, reason: "approval_canceled" },
    ]);

    // E. Approved OS link succeeds: connections.changed fires STRICTLY BEFORE connections.externalAdd,
    //    and payload is pure ServerAddResult ({ ok: true, id }) with ZERO link/token/origin/fingerprint/repaired!
    approveDialog = true;
    const timelineStart = timeline.length;
    coordinator.enqueue(remoteLink);
    await coordinator.whenIdle();
    expect(remoteHits).toBe(1);
    const addedEvents = timeline.slice(timelineStart);
    expect(addedEvents).toHaveLength(2);
    expect(addedEvents[0]?.kind).toBe("changed");
    expect(addedEvents[1]?.kind).toBe("externalAdd");
    const extEvt = addedEvents[1]!;
    if (extEvt.kind !== "externalAdd" || !extEvt.result.ok) throw new Error("expected ok externalAdd");
    expect(addedEvents[0]?.kind === "changed" && addedEvents[0].ids.includes(extEvt.result.id)).toBe(true);
    expect(extEvt.idsInRegistry).toContain(extEvt.result.id);
    expect(Object.keys(extEvt.result).sort()).toEqual(["id", "ok"]);
    const serialized = JSON.stringify(extEvt.result);
    expect(serialized).not.toContain(VALID_GRANT_TOKEN);
    expect(serialized).not.toContain(FP_A);
    expect(serialized).not.toContain(String(remoteServer.port));
    expect(serialized).not.toContain("127.0.0.1");

    // F. Home remote self-origin through external OS link path also reports remote_host_is_self with 0 hits to homeRemoteServer.
    coordinator.enqueue(homeSelfLink);
    await coordinator.whenIdle();
    expect(homeRemoteHits).toBe(0);
    expect(emitted.at(-1)).toEqual({ ok: false, reason: "remote_host_is_self" });
  });

  it("caps pre-ready external access links at 4 (dropping oldest, coalescing duplicates, logging count only without link content)", async () => {
    const registry = createConnectionRegistry();
    const probedPorts: number[] = [];
    const logs: string[] = [];
    const emitted: ExternalAddResult[] = [];

    const joinExec = createConnectionJoinExecutor({
      registry,
      confirmIdentity: async (_host, port) => {
        probedPorts.push(port);
      },
      confirmApproval: async () => false,
    });

    const coordinator = createExternalAccessLinkCoordinator({
      joinExecutor: joinExec,
      emitExternalAdd: (r) => emitted.push(r),
      log: (line) => logs.push(line),
    });

    const links = [44111, 44112, 44113, 44114, 44115, 44116].map((port, idx) =>
      encodeAccessLink({
        endpoint: `https://127.0.0.1:${port}`,
        token: `${VALID_GRANT_TOKEN}${idx}`,
        fingerprint: FP_A,
        label: `Host ${idx + 1}`,
      }),
    );

    // Enqueue 6 distinct links plus a duplicate of link[4] (port 44115) before document ready.
    coordinator.enqueue(links[0]!);
    coordinator.enqueue(links[1]!);
    coordinator.enqueue(links[2]!);
    coordinator.enqueue(links[3]!);
    coordinator.enqueue(links[4]!); // drops links[0]
    coordinator.enqueue(links[4]!); // exact duplicate -> coalesced, does NOT drop another link
    coordinator.enqueue(links[5]!); // drops links[1]

    expect(probedPorts).toEqual([]);
    expect(emitted).toEqual([]);

    coordinator.markDocumentReady();
    await coordinator.whenIdle();

    // Only the newest 4 distinct links (ports 44113..44116) were processed and triggered pre-approval TLS checks!
    expect(probedPorts).toEqual([44113, 44114, 44115, 44116]);
    expect(emitted).toHaveLength(4);
    expect(emitted.every((r) => !r.ok && r.reason === "approval_canceled")).toBe(true);

    // Logs record ONLY dropped count, NEVER any link text, token, port, host, or fingerprint.
    expect(logs).toHaveLength(2);
    for (const line of logs) {
      expect(line).toContain("dropped=1");
      expect(line).not.toContain("fleet://");
      expect(line).not.toContain(VALID_GRANT_TOKEN);
      expect(line).not.toContain(FP_A);
      expect(line).not.toContain("127.0.0.1");
      expect(line).not.toContain("44111");
      expect(line).not.toContain("44112");
    }
  });
});

describe("relay concurrency: open SSE streams do not block concurrent requests across 4 servers", () => {
  const SERVER_COUNT = 4;
  const SSE_PER_SERVER = 2;
  const CONCURRENT_REQS_PER_SERVER = 6;
  const PROBE_DELAY_MS = 15;

  async function runConcurrencyScenario(mode: "loopback-http" | "pinned-https"): Promise<{
    readonly elapsedMs: number;
    readonly maxInFlightPerServer: readonly number[];
  }> {
      const registry = createConnectionRegistry();
      const relay = createConnectionRelay({ registry });
      cleanups.push(() => relay.dispose());
      const appHandler = createDesktopAppProtocolHandler({ screenDistDir: makeTempDir(), relayHandler: relay.handler });

      const servers: Array<{
        id: string;
        handle: TestServerHandle;
        readonly sseResponses: http.ServerResponse[];
        inFlight: number;
        maxInFlight: number;
      }> = [];

      const managedLoopbackInputs: Array<{ readonly managedKey: string; readonly label: string; readonly origin: string }> = [];

      for (let s = 0; s < SERVER_COUNT; s += 1) {
        const entry = {
          id: "",
          handle: null as unknown as TestServerHandle,
          sseResponses: [] as http.ServerResponse[],
          inFlight: 0,
          maxInFlight: 0,
        };
        const handler = (req: http.IncomingMessage, res: http.ServerResponse): void => {
          const url = new URL(req.url ?? "/", "http://127.0.0.1");
          if (url.pathname === "/api/v1/events") {
            res.writeHead(200, {
              "Content-Type": "text/event-stream",
              "Cache-Control": "no-cache",
            });
            res.write(`data: ${JSON.stringify({ server: s, phase: "open" })}\n\n`);
            entry.sseResponses.push(res);
            return;
          }
          if (url.pathname === "/api/v1/probe") {
            entry.inFlight += 1;
            if (entry.inFlight > entry.maxInFlight) entry.maxInFlight = entry.inFlight;
            const reqIdx = Number(url.searchParams.get("q") ?? "-1");
            setTimeout(() => {
              entry.inFlight -= 1;
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ server: s, req: reqIdx }));
            }, PROBE_DELAY_MS);
            return;
          }
          res.writeHead(404);
          res.end();
        };

        const handle = mode === "loopback-http"
          ? await startHttpTestServer(handler)
          : await startHttpsTestServer(
            s % 2 === 0 ? CERT_A : CERT_B,
            s % 2 === 0 ? KEY_A : KEY_B,
            s % 2 === 0 ? FP_A : FP_B,
            handler,
          );

        if (mode === "loopback-http") {
          if (s === 0) {
            entry.id = registry.registerHome({ origin: handle.origin }).id;
          } else {
            managedLoopbackInputs.push({
              managedKey: `wsl:concurrency-${s}`,
              label: `Managed ${s}`,
              origin: handle.origin,
            });
          }
        } else {
          entry.id = registry.upsertRemote({
            origin: handle.origin,
            hostname: "127.0.0.1",
            port: handle.port,
            fingerprint: s % 2 === 0 ? FP_A : FP_B,
            label: `Remote ${s}`,
            approved: true,
          }).connection.id;
        }

        entry.handle = handle;
        servers.push(entry);
      }

      if (mode === "loopback-http") {
        registry.syncManagedTargets(managedLoopbackInputs);
        for (let s = 1; s < SERVER_COUNT; s += 1) {
          const found = registry.findByManagedKey(`wsl:concurrency-${s}`);
          if (!found) throw new Error(`missing managed target ${s}`);
          servers[s]!.id = found.id;
        }
      }

      // 1. Open 2 SSE streams on each of the 4 servers (= 8 live SSE streams) and verify initial delivery.
      const openSse: Array<{
        readonly serverIdx: number;
        readonly relayId: string;
        readonly reader: ReadableStreamDefaultReader<Uint8Array>;
      }> = [];
      const decoder = new TextDecoder();

      for (let s = 0; s < SERVER_COUNT; s += 1) {
        const srv = servers[s]!;
        for (let k = 0; k < SSE_PER_SERVER; k += 1) {
          const relayId = `${mode}-sse-${s}-${k}`;
          const res = await appHandler(
            new Request(`${DESKTOP_APP_ORIGIN}/s/${srv.id}/api/v1/events?slot=${k}`, {
              headers: {
                Accept: "text/event-stream",
                [RELAY_REQUEST_ID_HEADER]: relayId,
              },
            }),
          );
          expect(res.status).toBe(200);
          expect(res.body).not.toBeNull();
          const reader = res.body!.getReader();
          const first = await reader.read();
          expect(first.done).toBe(false);
          expect(decoder.decode(first.value)).toContain(`"server":${s}`);
          openSse.push({ serverIdx: s, relayId, reader });
        }
        expect(srv.handle.openStreams()).toBe(SSE_PER_SERVER);
      }
      expect(relay.activeCount()).toBe(SERVER_COUNT * SSE_PER_SERVER);

      // 2. While all 8 SSE streams stay open, send 6 concurrent requests to each server (= 24 total).
      const t0 = performance.now();
      const responses = await Promise.all(
        servers.flatMap((srv, s) =>
          Array.from({ length: CONCURRENT_REQS_PER_SERVER }, async (_, q) => {
            const res = await appHandler(
              new Request(`${DESKTOP_APP_ORIGIN}/s/${srv.id}/api/v1/probe?s=${s}&q=${q}`),
            );
            expect(res.status).toBe(200);
            const json = (await res.json()) as { server: number; req: number };
            return { expectedServer: s, expectedReq: q, json };
          }),
        ),
      );
      const elapsedMs = performance.now() - t0;

      expect(responses).toHaveLength(SERVER_COUNT * CONCURRENT_REQS_PER_SERVER);
      for (const item of responses) {
        expect(item.json).toEqual({ server: item.expectedServer, req: item.expectedReq });
      }
      // Every server actually served multiple concurrent requests alongside its 2 open SSE streams.
      for (const srv of servers) {
        expect(srv.maxInFlight).toBeGreaterThanOrEqual(2);
      }
      expect(elapsedMs).toBeLessThan(5_000);

      // 3. Confirm all 8 SSE streams are still alive after the 24 concurrent requests completed.
      for (let s = 0; s < SERVER_COUNT; s += 1) {
        const srv = servers[s]!;
        expect(srv.sseResponses).toHaveLength(SSE_PER_SERVER);
        for (const sseRes of srv.sseResponses) {
          sseRes.write(`data: ${JSON.stringify({ server: s, phase: "still-alive" })}\n\n`);
        }
      }
      await Promise.all(
        openSse.map(async (item) => {
          const next = await item.reader.read();
          expect(next.done).toBe(false);
          expect(decoder.decode(next.value)).toContain(`"phase":"still-alive"`);
        }),
      );

      // 4. Tear down all 8 SSE streams via cancelRelay and confirm zero leaked active relays/streams.
      for (const item of openSse) {
        expect(relay.cancelRelay(item.relayId)).toBe(true);
        await item.reader.cancel().catch(() => {});
      }
      await vi.waitFor(() => {
        expect(relay.activeCount()).toBe(0);
        for (const srv of servers) {
          expect(srv.handle.openStreams()).toBe(0);
        }
      }, { timeout: 2_000 });

      return {
        elapsedMs,
        maxInFlightPerServer: servers.map((srv) => srv.maxInFlight),
      };
  }

  it("does not block 6 concurrent requests per server across 4 loopback HTTP servers with 2 open SSE streams each", async () => {
    const result = await runConcurrencyScenario("loopback-http");
    expect(result.elapsedMs).toBeGreaterThan(0);
    expect(result.maxInFlightPerServer.every((n) => n >= 2)).toBe(true);
  });

  it("does not block 6 concurrent requests per server across 4 pinned HTTPS servers with 2 open SSE streams each", async () => {
    const result = await runConcurrencyScenario("pinned-https");
    expect(result.elapsedMs).toBeGreaterThan(0);
    expect(result.maxInFlightPerServer.every((n) => n >= 2)).toBe(true);
  });
});

describe("own-screen home shell republisher (main-process signals)", () => {
  it("deduplicates boot publish, backs off and deduplicates non-accepted logs, distinguishes transient relay failures from real restarts, and republishes on same-port new-token or cross-port restart", async () => {
    const published: string[] = [];
    const instanceChanges: HomeInstanceChangedEvent[] = [];
    const logs: string[] = [];
    let currentToken = "token-v1";
    let failCount = 0;
    let nowMs = 1_000_000;

    const republisher = createHomeShellRepublisher({
      publishShellHome: async (origin) => {
        published.push(origin);
        if (failCount > 0) {
          failCount -= 1;
          return { outcome: "rejected", token: null };
        }
        return { outcome: "accepted", token: currentToken };
      },
      onHomeInstanceChanged: (event) => {
        instanceChanges.push(event);
      },
      reconcileManagedHome: () => {},
      debounceReconcileMs: 10,
      failureBackoffBaseMs: 30_000,
      failureBackoffMaxMs: 300_000,
      now: () => nowMs,
      log: (m) => logs.push(m),
    });
    cleanups.push(() => republisher.dispose());

    const originA = "http://127.0.0.1:45101";
    const originB = "http://127.0.0.1:45102";

    // Boot: noteActiveOrigin publishes once; matching observeManagedHome and first SSE open do not duplicate.
    expect(await republisher.noteActiveOrigin(originA)).toBe("accepted");
    await republisher.observeManagedHome({ origin: originA, token: "token-v1" });
    await republisher.onHomeEventStreamOpened(originA);
    expect(published).toEqual([originA]);
    expect(instanceChanges).toEqual([]);

    // Same-port in-place restart / update (new lock token on same origin): notifies recovery & republishes.
    currentToken = "token-v2";
    await republisher.observeManagedHome({ origin: originA, token: "token-v2" });
    expect(published).toEqual([originA, originA]);
    expect(instanceChanges).toEqual([{ origin: originA, originChanged: false }]);

    // Repeated observation of the same proven instance stays silent.
    await republisher.observeManagedHome({ origin: originA, token: "token-v2" });
    expect(published).toEqual([originA, originA]);

    // Cross-port restart after home absence with repeated non-accepted outcomes:
    // (a) backoff suppresses 15s repeated PUTs and logs the same (origin, outcome) only once.
    await republisher.observeManagedHome(null);
    currentToken = "token-v3";
    failCount = 2;
    await republisher.observeManagedHome({ origin: originB, token: "token-v3" });
    expect(published).toEqual([originA, originA, originB]);
    expect(instanceChanges).toEqual([
      { origin: originA, originChanged: false },
      { origin: originB, originChanged: true },
    ]);

    // 15s later: still inside 30s backoff window -> suppressed (no PUT, no extra log).
    nowMs += 15_000;
    await republisher.observeManagedHome({ origin: originB, token: "token-v3" });
    expect(published).toEqual([originA, originA, originB]);

    // After 30s backoff elapses: retries once, fails again with same outcome -> backoff widens to 60s, log still deduplicated to 1 line!
    nowMs += 15_000;
    await republisher.observeManagedHome({ origin: originB, token: "token-v3" });
    expect(published).toEqual([originA, originA, originB, originB]);
    expect(logs.filter((l) => l.includes("did not succeed"))).toHaveLength(1);

    // 45s later: still inside 60s second backoff -> suppressed.
    nowMs += 45_000;
    await republisher.observeManagedHome({ origin: originB, token: "token-v3" });
    expect(published).toEqual([originA, originA, originB, originB]);

    // After 60s backoff elapses: retries and succeeds!
    nowMs += 15_000;
    await republisher.observeManagedHome({ origin: originB, token: "token-v3" });
    expect(published).toEqual([originA, originA, originB, originB, originB]);

    // (b) Single transient relay disconnect while the SAME proven (originB, token-v3) stays alive:
    // must NOT emit a false onHomeInstanceChanged / self-recovery or duplicate PUT.
    republisher.onHomeRelayDisconnected(originB);
    await republisher.observeManagedHome({ origin: originB, token: "token-v3" });
    expect(instanceChanges).toEqual([
      { origin: originA, originChanged: false },
      { origin: originB, originChanged: true },
    ]);
    expect(published).toEqual([originA, originA, originB, originB, originB]);

    // Transient SSE drop & reopen on the SAME (originB, token-v3): republishes with distinct reason, no self-recovery.
    republisher.onHomeRelayDisconnected(originB);
    await republisher.onHomeEventStreamOpened(originB);
    expect(published).toEqual([originA, originA, originB, originB, originB, originB]);
    expect(instanceChanges).toEqual([
      { origin: originA, originChanged: false },
      { origin: originB, originChanged: true },
    ]);
    expect(logs.some((l) => l.includes("reason=relay-event-stream-reopened"))).toBe(true);

    // Same-port restart where SSE reopens BEFORE observeManagedHome sees the new token:
    // notifies onHomeInstanceChanged once, and subsequent observeManagedHome does not duplicate it.
    currentToken = "token-v4";
    republisher.onHomeRelayDisconnected(originB);
    await republisher.onHomeEventStreamOpened(originB);
    await republisher.observeManagedHome({ origin: originB, token: "token-v4" });
    expect(published).toEqual([originA, originA, originB, originB, originB, originB, originB]);
    expect(instanceChanges).toEqual([
      { origin: originA, originChanged: false },
      { origin: originB, originChanged: true },
      { origin: originB, originChanged: false },
    ]);

    // Stale disconnect event from old originA must not flip disconnected state for originB.
    republisher.onHomeRelayDisconnected(originA);
    await republisher.onHomeEventStreamOpened(originB);
    expect(published).toEqual([originA, originA, originB, originB, originB, originB, originB]);
  });

  it("republishes when relayed home events WebSocket disconnects from upstream and reopens, but ignores client socketClose", async () => {
    const activeSockets = new Set<WsSocket>();
    const wss = new WebSocketServer({ noServer: true });
    cleanups.push(() => { wss.close(); });
    const eventsServer = await startHttpTestServer((req, res) => {
      if (req.url === EVENTS_TICKET_PATH && req.method === "POST") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ticket: "tk-home-events", ttlMs: 10_000 }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    eventsServer.server.on("upgrade", (req, socket, head) => {
      const url = new URL(req.url ?? "/", eventsServer.origin);
      if (url.pathname !== EVENTS_WS_PATH) {
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        activeSockets.add(ws);
        ws.once("close", () => { activeSockets.delete(ws); });
        ws.send(encodeConsoleEventFrame("ready", "ok"));
      });
    });

    const events: HomeRelayLifecycleEvent[] = [];
    const published: string[] = [];
    let reconciles = 0;

    const republisher = createHomeShellRepublisher({
      publishShellHome: async (origin) => {
        published.push(origin);
        return { outcome: "accepted", token: "token-live" };
      },
      onHomeInstanceChanged: () => {},
      reconcileManagedHome: () => {
        reconciles += 1;
      },
      debounceReconcileMs: 15,
    });
    cleanups.push(() => republisher.dispose());

    const registry = createConnectionRegistry();
    registry.registerHome({ origin: eventsServer.origin });
    const socketRelay = createConnectionSocketRelay({
      registry,
      emitMessage: () => {},
      emitClosed: () => {},
      onHomeRelayEvent: (event) => {
        events.push(event);
        if (event.kind === "disconnected") republisher.onHomeRelayDisconnected(event.origin);
        else void republisher.onHomeEventStreamOpened(event.origin);
      },
    });
    cleanups.push(() => socketRelay.dispose());

    const sender = { id: "main-doc" };

    // Initial boot publish.
    await republisher.noteActiveOrigin(eventsServer.origin);
    expect(published).toEqual([eventsServer.origin]);

    // First events WS open after clean boot: event fires, republisher does not duplicate.
    const open1 = await socketRelay.socketOpen({ id: HOME_CONNECTION_ID, kind: "events", fields: {} }, sender);
    expect(open1.ok).toBe(true);
    expect(events).toEqual([{ kind: "event-stream-opened", origin: eventsServer.origin }]);
    expect(published).toEqual([eventsServer.origin]);

    // Client-initiated socketClose must NOT emit a false upstream "disconnected" event.
    if (!open1.ok) throw new Error("expected open1");
    socketRelay.socketClose(open1.socketId, 1000, "client_close", sender);
    await new Promise((r) => setTimeout(r, 30));
    expect(events.filter((e) => e.kind === "disconnected")).toHaveLength(0);

    // Second events WS opens cleanly; now the upstream Console drops the socket (simulating kill/restart).
    const open2 = await socketRelay.socketOpen({ id: HOME_CONNECTION_ID, kind: "events", fields: {} }, sender);
    expect(open2.ok).toBe(true);
    expect(published).toEqual([eventsServer.origin]);

    for (const serverWs of [...activeSockets]) {
      serverWs.terminate();
    }
    await vi.waitFor(() => {
      expect(events.some((e) => e.kind === "disconnected")).toBe(true);
      expect(reconciles).toBeGreaterThanOrEqual(1);
    }, { timeout: 2_000 });

    // Reopening events WS after upstream disconnect triggers idempotent publishShellHome!
    const open3 = await socketRelay.socketOpen({ id: HOME_CONNECTION_ID, kind: "events", fields: {} }, sender);
    expect(open3.ok).toBe(true);
    await vi.waitFor(() => {
      expect(published).toEqual([eventsServer.origin, eventsServer.origin]);
    }, { timeout: 2_000 });

    if (open3.ok) socketRelay.socketClose(open3.socketId, 1000, "done", sender);
  });

  it("publishes desktop shell proof to managed WSL Consoles (accessPath=wsl) so relayed Desktop viewers receive native browserPreviews, and republishes across home origin change and WSL relay reconnect", async () => {
    const ownerId = "desktop-owner-win11";
    const wslManagedKey = "ubuntu-wsl-1";
    const wslLookupKey = wslConnectionKey(wslManagedKey);
    const previewJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    let wslToken = "wsl-token-v1";
    let wslManagingShellProven = false;
    const wslActiveWs = new Set<WsSocket>();
    const wslWss = new WebSocketServer({ noServer: true });
    const remoteWss = new WebSocketServer({ noServer: true });
    cleanups.push(() => {
      wslWss.close();
      remoteWss.close();
    });
    const wslShellPuts: Array<{
      readonly homeOrigin: string | null;
      readonly authorization: string | undefined;
      readonly owner: string | undefined;
      readonly secFetchSite: string | undefined;
      readonly accepted: boolean;
    }> = [];
    const samplePreview = {
      ownerId: "obj-wsl-1",
      participantId: "cmdr-wsl-1",
      actorLabel: "Commander",
      spaceId: "commodore:cmd-1",
      tabId: "tab-wsl-1",
      title: "WSL Docs",
      url: "https://example.com/",
      action: "navigating",
    };

    const wslExecutionHost = {
      managed: true,
      connected: true,
      status: "connected",
      hostLabel: "win11-host",
      platform: "win32",
      accessPath: "wsl",
    } as const;
    const broadcastWslState = (): void => {
      const surfaceMode = wslManagingShellProven ? "native" : "viewer";
      const availabilityFrame = encodeConsoleEventFrame("browser:availability", {
        available: true,
        reason: null,
        executionHost: wslExecutionHost,
        surfaceMode,
      });
      const useFrame = encodeConsoleEventFrame("objective-use:state", {
        browser: ["obj-wsl-1"],
        browserCommodores: ["cmd-1"],
        ...(wslManagingShellProven ? { browserPreviews: [samplePreview] } : {}),
      });
      for (const ws of wslActiveWs) {
        if (ws.readyState !== ws.OPEN) continue;
        ws.send(availabilityFrame);
        ws.send(useFrame);
      }
    };

    const homeServerA = await startHttpTestServer((req, res) => {
      if (req.url === DESKTOP_SHELL_PATH && req.method === "PUT") {
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const homeServerB = await startHttpTestServer((req, res) => {
      if (req.url === DESKTOP_SHELL_PATH && req.method === "PUT") {
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const wslServer = await startHttpTestServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === DESKTOP_SHELL_PATH && req.method === "PUT") {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { homeOrigin?: string | null };
          const authorization = typeof req.headers.authorization === "string" ? req.headers.authorization : undefined;
          const owner = typeof req.headers[DESKTOP_BROWSER_OWNER_HEADER] === "string" ? req.headers[DESKTOP_BROWSER_OWNER_HEADER] : undefined;
          const secFetchSite = typeof req.headers["sec-fetch-site"] === "string" ? req.headers["sec-fetch-site"] : undefined;
          const accepted = authorization === `Bearer ${wslToken}` && owner === ownerId && secFetchSite === undefined;
          wslShellPuts.push({
            homeOrigin: typeof parsed.homeOrigin === "string" ? parsed.homeOrigin : null,
            authorization,
            owner,
            secFetchSite,
            accepted,
          });
          if (!accepted) {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "unauthorized" }));
            return;
          }
          const changed = !wslManagingShellProven;
          wslManagingShellProven = true;
          if (changed) broadcastWslState();
          res.writeHead(204);
          res.end();
        });
        return;
      }
      if (url.pathname === EVENTS_TICKET_PATH && req.method === "POST") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ticket: "tk-wsl-events", ttlMs: 10_000 }));
        return;
      }
      if (url.pathname === "/api/v1/browser" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          available: true,
          reason: null,
          executionHost: wslExecutionHost,
          surfaceMode: wslManagingShellProven ? "native" : "viewer",
        }));
        return;
      }
      if (url.pathname === "/api/v1/objective-use" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          browser: ["obj-wsl-1"],
          browserCommodores: ["cmd-1"],
          ...(wslManagingShellProven ? { browserPreviews: [samplePreview] } : {}),
        }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    wslServer.server.on("upgrade", (req, socket, head) => {
      const url = new URL(req.url ?? "/", wslServer.origin);
      if (url.pathname !== EVENTS_WS_PATH) {
        socket.destroy();
        return;
      }
      wslWss.handleUpgrade(req, socket, head, (ws) => {
        wslActiveWs.add(ws);
        ws.once("close", () => { wslActiveWs.delete(ws); });
        const surfaceMode = wslManagingShellProven ? "native" : "viewer";
        ws.send(encodeConsoleEventFrame("browser:availability", {
          available: true,
          reason: null,
          executionHost: wslExecutionHost,
          surfaceMode,
        }));
        ws.send(encodeConsoleEventFrame("objective-use:state", {
          browser: ["obj-wsl-1"],
          browserCommodores: ["cmd-1"],
          ...(wslManagingShellProven ? { browserPreviews: [samplePreview] } : {}),
        }));
      });
    });
    const remoteServer = await startHttpsTestServer(CERT_A, KEY_A, FP_A, (req, res) => {
      if (req.url === EVENTS_TICKET_PATH && req.method === "POST") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ticket: "tk-remote-events", ttlMs: 10_000 }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    remoteServer.server.on("upgrade", (req, socket, head) => {
      const url = new URL(req.url ?? "/", remoteServer.origin);
      if (url.pathname !== EVENTS_WS_PATH) {
        socket.destroy();
        return;
      }
      remoteWss.handleUpgrade(req, socket, head, (ws) => {
        ws.send(encodeConsoleEventFrame("ready", "ok"));
      });
    });

    const registry = createConnectionRegistry();
    registry.registerHome({ origin: homeServerA.origin });
    registry.syncManagedTargets([{ managedKey: wslManagedKey, label: "Ubuntu", origin: wslServer.origin }]);
    const wslRegistered = registry.findByManagedKey(wslManagedKey);
    if (!wslRegistered) throw new Error("missing WSL managed connection");
    const remoteRegistered = registry.upsertRemote({
      origin: remoteServer.origin,
      hostname: "127.0.0.1",
      port: remoteServer.port,
      fingerprint: FP_A,
      label: "Remote",
      approved: true,
    }).connection;

    let currentHomeOrigin = homeServerA.origin;
    const currentWslConnection = (): ManagedBrowserConnection => ({
      key: wslLookupKey,
      origin: wslServer.origin,
      token: wslToken,
      ownerId,
      accessPath: "wsl",
    });

    const managedEvents: ManagedRelayLifecycleEvent[] = [];
    let reconciles = 0;
    const republisher = createHomeShellRepublisher({
      publishShellHome: async (origin, provenConnection) => {
        const managed: ManagedBrowserConnection | null = provenConnection && provenConnection.origin === origin
          ? provenConnection
          : origin === wslServer.origin
            ? currentWslConnection()
            : origin === currentHomeOrigin
              ? { key: "home", origin, token: "home-token", ownerId, accessPath: "loopback" }
              : null;
        const headers = shellPublishHeaders(origin, managed);
        const res = await fetch(`${origin}${DESKTOP_SHELL_PATH}`, {
          method: "PUT",
          headers,
          body: JSON.stringify({ homeOrigin: currentHomeOrigin }),
        });
        await res.arrayBuffer();
        return { outcome: res.ok ? "accepted" : res.status === 401 ? "unauthorized" : "rejected", token: managed?.token ?? null };
      },
      onHomeInstanceChanged: ({ origin }) => {
        currentHomeOrigin = origin;
      },
      reconcileManagedHome: () => {
        reconciles += 1;
      },
      debounceReconcileMs: 15,
    });
    cleanups.push(() => republisher.dispose());

    const handleHomeRelayEvent = (event: HomeRelayLifecycleEvent): void => {
      if (event.kind === "disconnected") republisher.onHomeRelayDisconnected(event.origin);
      else void republisher.onHomeEventStreamOpened(event.origin);
    };
    const handleManagedRelayEvent = (event: ManagedRelayLifecycleEvent): void => {
      managedEvents.push(event);
      const key = wslConnectionKey(event.managedKey);
      if (event.kind === "disconnected") republisher.onManagedWslRelayDisconnected(key, event.origin);
      else void republisher.onManagedWslEventStreamOpened(key, event.origin);
    };

    const relay = createConnectionRelay({
      registry,
      userAgent: "FleetDesktop Electron/35.0.0",
      onHomeRelayEvent: handleHomeRelayEvent,
      onManagedRelayEvent: handleManagedRelayEvent,
    });
    cleanups.push(() => relay.dispose());
    const wsChunks: string[] = [];
    const socketRelay = createConnectionSocketRelay({
      registry,
      userAgent: "FleetDesktop Electron/35.0.0",
      emitMessage: (_sender, ev) => {
        if (typeof ev.data === "string") wsChunks.push(ev.data);
      },
      emitClosed: () => {},
      onHomeRelayEvent: handleHomeRelayEvent,
      onManagedRelayEvent: handleManagedRelayEvent,
    });
    cleanups.push(() => socketRelay.dispose());
    const sender = { id: "main-wsl-doc" };
    const appHandler = createDesktopAppProtocolHandler({ screenDistDir: makeTempDir(), relayHandler: relay.handler });

    // A. Before home boots (activeOrigin=null), relayed viewer sees WSL as viewer-only.
    const preBrowser = await (await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/${wslRegistered.id}/api/v1/browser`))).json();
    expect(preBrowser).toMatchObject({ executionHost: { accessPath: "wsl" }, surfaceMode: "viewer" });
    const preUse = await (await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/${wslRegistered.id}/api/v1/objective-use`))).json() as Record<string, unknown>;
    expect("browserPreviews" in preUse).toBe(false);

    // Open relayed Desktop viewer events WebSocket and observe WSL BEFORE home activeOrigin is ready -> deferred without burning backoff.
    const wsOpen1 = await socketRelay.socketOpen({ id: wslRegistered.id, kind: "events", fields: {} }, sender);
    expect(wsOpen1.ok).toBe(true);
    await republisher.observeManagedWsl([currentWslConnection()]);
    expect(wslShellPuts).toHaveLength(0);

    // B. Home boots (noteActiveOrigin) -> tracked WSL Console immediately receives PUT /api/v1/desktop/shell with lock+owner headers and Windows homeOrigin.
    expect(await republisher.noteActiveOrigin(homeServerA.origin)).toBe("accepted");
    expect(wslShellPuts).toHaveLength(1);
    expect(wslShellPuts[0]).toEqual({
      homeOrigin: homeServerA.origin,
      authorization: "Bearer wsl-token-v1",
      owner: ownerId,
      secFetchSite: undefined,
      accepted: true,
    });

    // Already-open relayed Desktop viewer events WebSocket immediately receives native availability + browserPreviews!
    await vi.waitFor(() => {
      const joined = wsChunks.join("");
      expect(joined).toContain(`"surfaceMode":"native"`);
      expect(joined).toContain(`"accessPath":"wsl"`);
      expect(joined).toContain(`"browserPreviews"`);
      expect(joined).toContain(`"tabId":"tab-wsl-1"`);
    }, { timeout: 2_000 });

    // Relayed browser status and objective-use now work natively.
    expect(await (await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/${wslRegistered.id}/api/v1/browser`))).json()).toMatchObject({
      executionHost: { accessPath: "wsl" },
      surfaceMode: "native",
    });
    expect(await (await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/${wslRegistered.id}/api/v1/objective-use`))).json()).toMatchObject({
      browserPreviews: [samplePreview],
    });

    // C. Deduplication and unverified keepKeys preserve state; absence + re-appearance publishes directly via observeManagedWsl.
    await republisher.observeManagedWsl([currentWslConnection()]);
    await republisher.observeManagedWsl([], { keepKeys: new Set([wslLookupKey]) });
    await republisher.observeManagedWsl([currentWslConnection()]);
    expect(wslShellPuts).toHaveLength(1);
    await republisher.observeManagedWsl([]);
    wslManagingShellProven = false;
    await republisher.observeManagedWsl([currentWslConnection()]);
    expect(wslShellPuts).toHaveLength(2);

    // D. Home origin change republishes the updated homeOrigin to tracked WSL Consoles.
    await republisher.observeManagedHome({ origin: homeServerB.origin, token: "home-token-v2" });
    expect(wslShellPuts).toHaveLength(3);
    expect(wslShellPuts[2]?.homeOrigin).toBe(homeServerB.origin);

    // E. Client socketClose does NOT emit a false disconnect; remote HTTPS never emits onManagedRelayEvent.
    if (!wsOpen1.ok) throw new Error("expected wsOpen1");
    socketRelay.socketClose(wsOpen1.socketId, 1000, "client_close", sender);
    await new Promise((r) => setTimeout(r, 30));
    expect(managedEvents.filter((e) => e.kind === "disconnected")).toHaveLength(0);

    const remoteWs = await socketRelay.socketOpen({ id: remoteRegistered.id, kind: "events", fields: {} }, sender);
    expect(remoteWs.ok).toBe(true);
    if (remoteWs.ok) socketRelay.socketClose(remoteWs.socketId, 1000, "done", sender);
    expect(managedEvents.some((e) => e.connectionId === remoteRegistered.id)).toBe(false);

    // F. Upstream WSL events WS drop + in-place restart (new token, proof reset) -> reopen republishes with new token and restores browserPreviews!
    const wsOpen2 = await socketRelay.socketOpen({ id: wslRegistered.id, kind: "events", fields: {} }, sender);
    expect(wsOpen2.ok).toBe(true);

    wslToken = "wsl-token-v2";
    wslManagingShellProven = false;
    for (const serverWs of [...wslActiveWs]) {
      serverWs.terminate();
    }
    await vi.waitFor(() => {
      expect(managedEvents.some((e) => e.kind === "disconnected" && e.managedKey === wslManagedKey)).toBe(true);
      expect(reconciles).toBeGreaterThanOrEqual(1);
    }, { timeout: 2_000 });

    const wsOpen3 = await socketRelay.socketOpen({ id: wslRegistered.id, kind: "events", fields: {} }, sender);
    expect(wsOpen3.ok).toBe(true);

    await vi.waitFor(() => {
      expect(wslShellPuts).toHaveLength(4);
      expect(wslShellPuts[3]).toEqual({
        homeOrigin: homeServerB.origin,
        authorization: "Bearer wsl-token-v2",
        owner: ownerId,
        secFetchSite: undefined,
        accepted: true,
      });
    }, { timeout: 2_000 });

    expect(await (await appHandler(new Request(`${DESKTOP_APP_ORIGIN}/s/${wslRegistered.id}/api/v1/objective-use`))).json()).toMatchObject({
      browserPreviews: [samplePreview],
    });
    if (wsOpen3.ok) socketRelay.socketClose(wsOpen3.socketId, 1000, "done", sender);
  });
});

describe("legacy remote pairing cookie migration (Admiral 5 checkpoints)", () => {
  it("migrates only known-hosts pairing cookie bound to its fingerprint, keeps legacy storage read-only, logs zero secrets, and joins without re-pairing", async () => {
    const PAIR_SECRET = "legacy-pairing-secret-token-xyz987";
    const SESSION_SECRET = "legacy-session-secret-must-not-migrate";
    const SIBLING_SECRET = "sibling-port-secret-must-not-migrate";
    const OTHER_SECRET = "other-cookie-must-not-migrate";

    let receivedJoinCookieHeader: string | undefined;
    const remoteServer = await startHttpsTestServer(CERT_A, KEY_A, FP_A, (req, res) => {
      if (req.url === "/api/v1/join" && req.method === "POST") {
        receivedJoinCookieHeader = typeof req.headers.cookie === "string" ? req.headers.cookie : undefined;
        const expected = `${legacyPairingCookieName(remoteServer.port)}=${PAIR_SECRET}`;
        if (receivedJoinCookieHeader === expected) {
          res.writeHead(200, {
            "Content-Type": "application/json",
            "Set-Cookie": [
              `fleet_console_session_${remoteServer.port}=FRESH_SESSION_AFTER_MIGRATION; HttpOnly; Secure; SameSite=Strict; Path=/`,
              `${legacyPairingCookieName(remoteServer.port)}=${PAIR_SECRET}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=31536000`,
            ],
          });
          res.end(JSON.stringify({ access: "full" }));
          return;
        }
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "pairing_required" }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const dir = makeTempDir();
    const userDataDir = path.join(dir, "userData");
    const statePath = path.join(userDataDir, "desktop-connections.json");
    const cookiesPath = path.join(userDataDir, "desktop-relay-cookies.json");
    const knownHostsPath = path.join(dir, "console", "remote", "known-hosts.json");
    fs.mkdirSync(path.dirname(knownHostsPath), { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });

    const mismatchedOrigin = "https://remote-mismatch.local:9443";
    const knownHostsPayload = `${JSON.stringify({
      version: 1,
      hosts: [
        {
          id: "known-host-a",
          label: "Remote A",
          origin: remoteServer.origin,
          hostname: "127.0.0.1",
          port: remoteServer.port,
          fingerprint: FP_A,
          addedAt: 1_700_000_000_000,
          lastOpenedAt: null,
        },
        {
          id: "known-host-mismatch",
          label: "Remote Mismatch",
          origin: mismatchedOrigin,
          hostname: "remote-mismatch.local",
          port: 9443,
          fingerprint: FP_A,
          addedAt: 1_700_000_000_000,
          lastOpenedAt: null,
        },
        {
          id: "known-host-bad-fp",
          label: "Bad Fingerprint",
          origin: "https://remote-badfp.local:9444",
          hostname: "remote-badfp.local",
          port: 9444,
          fingerprint: "not-a-valid-sha256",
          addedAt: 1_700_000_000_000,
          lastOpenedAt: null,
        },
      ],
    }, null, 2)}\n`;
    fs.writeFileSync(knownHostsPath, knownHostsPayload, "utf8");

    const logs: string[] = [];
    const safeStorageCalls: string[] = [];
    const fakeSafeStorage: SafeStorageLike = {
      isEncryptionAvailable: () => {
        safeStorageCalls.push("isEncryptionAvailable");
        return true;
      },
      encryptString: (plaintext) => {
        safeStorageCalls.push("encryptString");
        return Buffer.from(`enc:${plaintext}`, "utf8");
      },
      decryptString: (ciphertext) => {
        safeStorageCalls.push("decryptString");
        const text = ciphertext.toString("utf8");
        if (!text.startsWith("enc:")) throw new Error("bad_ciphertext");
        return text.slice(4);
      },
    };

    const registry = createConnectionRegistry({
      statePath,
      cookiesPath,
      knownHostsPath,
      cookieCipher: createSafeStorageCookieCipher(fakeSafeStorage),
      log: (m) => logs.push(m),
    });
    // Simulate that remote-mismatch.local was already re-paired in the new shell with FP_B.
    registry.upsertRemote({
      origin: mismatchedOrigin,
      hostname: "remote-mismatch.local",
      port: 9443,
      fingerprint: FP_B,
      label: "Remote Mismatch",
      approved: true,
    });

    const futureEpochSec = Math.floor(Date.now() / 1000) + 86_400;
    const pastEpochSec = Math.floor(Date.now() / 1000) - 60;
    const legacyCookiesByOrigin = new Map<string, LegacyCookieLike[]>([
      [
        remoteServer.origin,
        [
          { name: `fleet_console_session_${remoteServer.port}`, value: SESSION_SECRET, secure: true, hostOnly: true, path: "/", domain: "127.0.0.1" },
          { name: "fleet_console_pairing_65000", value: SIBLING_SECRET, secure: true, hostOnly: true, path: "/", domain: "127.0.0.1", expirationDate: futureEpochSec },
          { name: "other_app_cookie", value: OTHER_SECRET, secure: true, hostOnly: true, path: "/", domain: "127.0.0.1", expirationDate: futureEpochSec },
          // Invalid candidates with same name must be skipped in favor of the valid host-only Secure cookie.
          { name: legacyPairingCookieName(remoteServer.port), value: "insecure-reject", secure: false, hostOnly: true, path: "/", domain: "127.0.0.1", expirationDate: futureEpochSec },
          { name: legacyPairingCookieName(remoteServer.port), value: "domain-wildcard-reject", secure: true, hostOnly: false, path: "/", domain: ".127.0.0.1", expirationDate: futureEpochSec },
          { name: legacyPairingCookieName(remoteServer.port), value: "expired-reject", secure: true, hostOnly: true, path: "/", domain: "127.0.0.1", expirationDate: pastEpochSec },
          { name: legacyPairingCookieName(remoteServer.port), value: PAIR_SECRET, secure: true, hostOnly: true, httpOnly: true, path: "/", domain: "127.0.0.1", expirationDate: futureEpochSec },
        ],
      ],
      [
        mismatchedOrigin,
        [{ name: "fleet_console_pairing_9443", value: "mismatch-fp-secret", secure: true, hostOnly: true, path: "/", domain: "remote-mismatch.local", expirationDate: futureEpochSec }],
      ],
      [
        "https://unlisted.local:7443",
        [{ name: "fleet_console_pairing_7443", value: "unlisted-secret", secure: true, hostOnly: true, path: "/", domain: "unlisted.local", expirationDate: futureEpochSec }],
      ],
    ]);
    const legacySnapshotBefore = JSON.stringify([...legacyCookiesByOrigin.entries()]);
    const queriedOrigins: string[] = [];

    const result = await migrateLegacyPairingCookies({
      userDataDir,
      knownHostsPath,
      registry,
      readLegacyCookies: async (origin) => {
        queriedOrigins.push(origin);
        return legacyCookiesByOrigin.get(origin) ?? [];
      },
      log: (m) => logs.push(m),
    });

    expect(result).toEqual({
      status: "migrated",
      inspectedHosts: 1,
      migratedCount: 1,
      migratedIds: ["known-host-a"],
    });

    // Checkpoint 1: ONLY known-host-a was queried; mismatched fingerprint, invalid fingerprint, and unlisted origin were never queried.
    expect(queriedOrigins).toEqual([remoteServer.origin]);
    const creds = registry.snapshotRequestCredentials("known-host-a");
    expect(creds?.cookieHeader).toBe(`${legacyPairingCookieName(remoteServer.port)}=${PAIR_SECRET}`);
    expect(registry.snapshotRequestCredentials("known-host-mismatch")?.cookieHeader).toBeNull();

    // Direct defense-in-depth checks on importLegacyPairingCookie & selectLegacyPairingCookie.
    expect(
      await registry.importLegacyPairingCookie({
        id: "known-host-mismatch",
        expectedFingerprint: FP_A,
        name: "fleet_console_pairing_9443",
        value: "should-reject-fp",
        expiresAtMs: null,
      }),
    ).toBe(false);
    expect(
      await registry.importLegacyPairingCookie({
        id: "known-host-a",
        expectedFingerprint: FP_A,
        name: `fleet_console_session_${remoteServer.port}`,
        value: SESSION_SECRET,
        expiresAtMs: null,
      }),
    ).toBe(false);
    expect(
      selectLegacyPairingCookie(
        [{ name: "fleet_console_pairing_8443", value: "bad-path", secure: true, hostOnly: true, path: "/sub", domain: "box.local" }],
        { hostname: "box.local", port: 8443 },
        Date.now(),
      ),
    ).toBeNull();

    // Checkpoint 3: Legacy stores (known-hosts.json & legacy cookies) are completely unmodified.
    expect(fs.readFileSync(knownHostsPath, "utf8")).toBe(knownHostsPayload);
    expect(JSON.stringify([...legacyCookiesByOrigin.entries()])).toBe(legacySnapshotBefore);

    // Checkpoint 4: Zero cookie values, origins, hostnames, or fingerprints in logs, marker file, or result.
    const markerPath = path.join(userDataDir, "desktop-legacy-cookie-migration.json");
    const markerText = fs.readFileSync(markerPath, "utf8");
    const combinedAudit = `${logs.join("\n")}\n${markerText}\n${JSON.stringify(result)}`;
    for (const secret of [
      PAIR_SECRET,
      SESSION_SECRET,
      SIBLING_SECRET,
      OTHER_SECRET,
      remoteServer.origin,
      mismatchedOrigin,
      "remote-mismatch.local",
      "unlisted.local",
      FP_A,
      FP_B,
    ]) {
      expect(combinedAudit).not.toContain(secret);
    }
    if (process.platform !== "win32") {
      expect(fs.statSync(cookiesPath).mode & 0o777).toBe(COOKIE_FILE_MODE);
      expect(fs.statSync(markerPath).mode & 0o777).toBe(COOKIE_FILE_MODE);
    }

    // End-to-end join proof: migrated pairing cookie joins the pinned remote HTTPS server WITHOUT re-pairing.
    const joinExec = createConnectionJoinExecutor({
      registry,
      confirmApproval: async () => false, // Must NOT prompt for approval/re-pairing!
    });
    expect(await joinExec.join("known-host-a", "open")).toEqual({ kind: "joined", access: "full" });
    expect(receivedJoinCookieHeader).toBe(`${legacyPairingCookieName(remoteServer.port)}=${PAIR_SECRET}`);
    expect(registry.snapshotRequestCredentials("known-host-a")?.cookieHeader).toContain("FRESH_SESSION_AFTER_MIGRATION");
  });

  it("runs only once and never revives a forgotten migrated server or its cookie on subsequent boots while leaving known-hosts.json intact", async () => {
    const dir = makeTempDir();
    const userDataDir = path.join(dir, "userData");
    const statePath = path.join(userDataDir, "desktop-connections.json");
    const cookiesPath = path.join(userDataDir, "desktop-relay-cookies.json");
    const knownHostsPath = path.join(dir, "console", "remote", "known-hosts.json");
    fs.mkdirSync(path.dirname(knownHostsPath), { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });

    const remoteOrigin = "https://studio.example.local:8443";
    const knownHostsContent = `${JSON.stringify({
      version: 1,
      hosts: [
        {
          id: "studio-1",
          label: "Studio",
          origin: remoteOrigin,
          hostname: "studio.example.local",
          port: 8443,
          fingerprint: FP_A,
          addedAt: 1_700_000_000_000,
          lastOpenedAt: null,
        },
      ],
    }, null, 2)}\n`;
    fs.writeFileSync(knownHostsPath, knownHostsContent, "utf8");

    const futureEpochSec = Math.floor(Date.now() / 1000) + 86_400;
    let readCalls = 0;
    const readLegacyCookies = async (): Promise<readonly LegacyCookieLike[]> => {
      readCalls += 1;
      return [{ name: "fleet_console_pairing_8443", value: "pair-once-token", secure: true, hostOnly: true, path: "/", domain: "studio.example.local", expirationDate: futureEpochSec }];
    };

    // Boot 1: migrates once and stores pairing cookie.
    const reg1 = createConnectionRegistry({ statePath, cookiesPath, knownHostsPath });
    const res1 = await migrateLegacyPairingCookies({ userDataDir, knownHostsPath, registry: reg1, readLegacyCookies });
    expect(res1).toEqual({ status: "migrated", inspectedHosts: 1, migratedCount: 1, migratedIds: ["studio-1"] });
    expect(readCalls).toBe(1);
    expect(reg1.snapshotRequestCredentials("studio-1")?.cookieHeader).toBe("fleet_console_pairing_8443=pair-once-token");

    // User forgets the server in the new shell.
    expect(reg1.forget("studio-1").removed).toBe(true);
    expect(reg1.get("studio-1")).toBeNull();
    // Legacy known-hosts.json remains strictly untouched for rollback.
    expect(fs.readFileSync(knownHostsPath, "utf8")).toBe(knownHostsContent);

    // Boot 2: neither the forgotten server nor its legacy cookie revives, and readLegacyCookies is NOT called.
    const reg2 = createConnectionRegistry({ statePath, cookiesPath, knownHostsPath });
    expect(reg2.findByOrigin(remoteOrigin)).toBeNull();
    expect(reg2.get("studio-1")).toBeNull();
    const res2 = await migrateLegacyPairingCookies({ userDataDir, knownHostsPath, registry: reg2, readLegacyCookies });
    expect(res2).toEqual({ status: "already_completed" });
    expect(readCalls).toBe(1);

    // If the user later deliberately re-adds the server in the new shell, it persists cleanly across Boot 3.
    reg2.upsertRemote({
      origin: remoteOrigin,
      hostname: "studio.example.local",
      port: 8443,
      fingerprint: FP_B,
      label: "Studio Re-Added",
      approved: true,
    });
    const reg3 = createConnectionRegistry({ statePath, cookiesPath, knownHostsPath });
    const reloaded = reg3.findByOrigin(remoteOrigin);
    expect(reloaded).not.toBeNull();
    expect(reloaded?.fingerprint).toBe(FP_B);
    expect(reloaded?.label).toBe("Studio Re-Added");
  });

  it("stamps completed on 0 remotes (0 legacy reads on next boot), counts known-hosts parse errors and strict cookie persist failures toward 3-attempt abandon without leaking secrets", async () => {
    const dir = makeTempDir();

    let safeStorageCalls = 0;
    const spySafeStorage: SafeStorageLike = {
      isEncryptionAvailable: () => { safeStorageCalls += 1; return true; },
      encryptString: (s) => { safeStorageCalls += 1; return Buffer.from(s, "utf8"); },
      decryptString: (b) => { safeStorageCalls += 1; return b.toString("utf8"); },
    };
    let legacyReadCalls = 0;
    const spyReadLegacy = async (): Promise<readonly LegacyCookieLike[]> => {
      legacyReadCalls += 1;
      return [];
    };

    // (c-1) Absent known-hosts.json (0 remotes) -> stamps completed marker (0600), 0 legacy reads, 0 safeStorage;
    // even after a remote is later added in the new shell, next boot returns already_completed with 0 readLegacyCookies calls.
    const userDataAbsent = path.join(dir, "ud-absent");
    const absentKnownHosts = path.join(dir, "console-absent", "remote", "known-hosts.json");
    fs.mkdirSync(userDataAbsent, { recursive: true });
    const regAbsent = createConnectionRegistry({
      statePath: path.join(userDataAbsent, "desktop-connections.json"),
      cookiesPath: path.join(userDataAbsent, "desktop-relay-cookies.json"),
      knownHostsPath: absentKnownHosts,
      cookieCipher: createSafeStorageCookieCipher(spySafeStorage),
    });
    expect(
      await migrateLegacyPairingCookies({
        userDataDir: userDataAbsent,
        knownHostsPath: absentKnownHosts,
        registry: regAbsent,
        readLegacyCookies: spyReadLegacy,
      }),
    ).toEqual({ status: "no_known_hosts" });
    expect(legacyReadCalls).toBe(0);
    expect(safeStorageCalls).toBe(0);
    const absentMarkerPath = path.join(userDataAbsent, "desktop-legacy-cookie-migration.json");
    expect(JSON.parse(fs.readFileSync(absentMarkerPath, "utf8")).status).toBe("completed");
    if (process.platform !== "win32") {
      expect(fs.statSync(absentMarkerPath).mode & 0o777).toBe(COOKIE_FILE_MODE);
    }

    // Next boot after user adds a remote in the new shell -> already_completed, readLegacyCookies still 0.
    fs.mkdirSync(path.dirname(absentKnownHosts), { recursive: true });
    fs.writeFileSync(absentKnownHosts, JSON.stringify({
      version: 1,
      hosts: [{ id: "new-remote", label: "New", origin: "https://new-remote.local:8443", hostname: "new-remote.local", port: 8443, fingerprint: FP_A }],
    }), "utf8");
    const regAbsentBoot2 = createConnectionRegistry({
      statePath: path.join(userDataAbsent, "desktop-connections.json"),
      cookiesPath: path.join(userDataAbsent, "desktop-relay-cookies.json"),
      knownHostsPath: absentKnownHosts,
      cookieCipher: createSafeStorageCookieCipher(spySafeStorage),
    });
    expect(
      await migrateLegacyPairingCookies({
        userDataDir: userDataAbsent,
        knownHostsPath: absentKnownHosts,
        registry: regAbsentBoot2,
        readLegacyCookies: spyReadLegacy,
      }),
    ).toEqual({ status: "already_completed" });
    expect(legacyReadCalls).toBe(0);
    expect(safeStorageCalls).toBe(0);

    // (c-2) Valid known-hosts.json with 0 valid remotes -> stamps completed, 0 legacy reads, 0 safeStorage;
    // next boot returns already_completed with 0 legacy reads.
    const userDataEmpty = path.join(dir, "ud-empty");
    const emptyKnownHosts = path.join(dir, "console-empty", "remote", "known-hosts.json");
    fs.mkdirSync(userDataEmpty, { recursive: true });
    fs.mkdirSync(path.dirname(emptyKnownHosts), { recursive: true });
    fs.writeFileSync(emptyKnownHosts, JSON.stringify({
      version: 1,
      hosts: [
        { id: "loopback", label: "Local", origin: "http://127.0.0.1:4173", hostname: "127.0.0.1", port: 4173, fingerprint: FP_A },
        { id: "nofp", label: "NoFP", origin: "https://nofp.local:8443", hostname: "nofp.local", port: 8443, fingerprint: "" },
      ],
    }), "utf8");
    const regInvalid = createConnectionRegistry({
      statePath: path.join(userDataEmpty, "desktop-connections.json"),
      cookiesPath: path.join(userDataEmpty, "desktop-relay-cookies.json"),
      knownHostsPath: emptyKnownHosts,
      cookieCipher: createSafeStorageCookieCipher(spySafeStorage),
    });
    expect(
      await migrateLegacyPairingCookies({
        userDataDir: userDataEmpty,
        knownHostsPath: emptyKnownHosts,
        registry: regInvalid,
        readLegacyCookies: spyReadLegacy,
      }),
    ).toEqual({ status: "no_known_hosts" });
    expect(JSON.parse(fs.readFileSync(path.join(userDataEmpty, "desktop-legacy-cookie-migration.json"), "utf8")).status).toBe("completed");
    expect(
      await migrateLegacyPairingCookies({
        userDataDir: userDataEmpty,
        knownHostsPath: emptyKnownHosts,
        registry: regInvalid,
        readLegacyCookies: spyReadLegacy,
      }),
    ).toEqual({ status: "already_completed" });
    expect(legacyReadCalls).toBe(0);
    expect(safeStorageCalls).toBe(0);

    // (c-3) Corrupted/unparseable known-hosts.json is counted as a failure attempt (NOT no_known_hosts/completed),
    // abandons after 3 consecutive failures, and never touches readLegacyCookies or safeStorage.
    const userDataCorrupt = path.join(dir, "ud-corrupt");
    const corruptKnownHosts = path.join(dir, "console-corrupt", "remote", "known-hosts.json");
    fs.mkdirSync(userDataCorrupt, { recursive: true });
    fs.mkdirSync(path.dirname(corruptKnownHosts), { recursive: true });
    fs.writeFileSync(corruptKnownHosts, "{not-valid-json", "utf8");
    const regCorrupt = createConnectionRegistry({
      statePath: path.join(userDataCorrupt, "desktop-connections.json"),
      cookiesPath: path.join(userDataCorrupt, "desktop-relay-cookies.json"),
      knownHostsPath: corruptKnownHosts,
      cookieCipher: createSafeStorageCookieCipher(spySafeStorage),
    });
    const corruptLogs: string[] = [];
    expect(
      (await migrateLegacyPairingCookies({ userDataDir: userDataCorrupt, knownHostsPath: corruptKnownHosts, registry: regCorrupt, readLegacyCookies: spyReadLegacy, log: (m) => corruptLogs.push(m) })).status,
    ).toBe("failed");
    expect(JSON.parse(fs.readFileSync(path.join(userDataCorrupt, "desktop-legacy-cookie-migration.json"), "utf8")).status).toBe("failed");
    expect(
      (await migrateLegacyPairingCookies({ userDataDir: userDataCorrupt, knownHostsPath: corruptKnownHosts, registry: regCorrupt, readLegacyCookies: spyReadLegacy, log: (m) => corruptLogs.push(m) })).status,
    ).toBe("failed");
    expect(
      await migrateLegacyPairingCookies({ userDataDir: userDataCorrupt, knownHostsPath: corruptKnownHosts, registry: regCorrupt, readLegacyCookies: spyReadLegacy, log: (m) => corruptLogs.push(m) }),
    ).toEqual({ status: "abandoned", attempts: 3 });
    expect(
      await migrateLegacyPairingCookies({ userDataDir: userDataCorrupt, knownHostsPath: corruptKnownHosts, registry: regCorrupt, readLegacyCookies: spyReadLegacy, log: (m) => corruptLogs.push(m) }),
    ).toEqual({ status: "abandoned", attempts: 3 });
    expect(legacyReadCalls).toBe(0);
    expect(safeStorageCalls).toBe(0);
    expect(corruptLogs.join("\n")).not.toContain("{not-valid-json");

    // (a) Strict cookie persistence: if saving desktop-relay-cookies.json fails, importLegacyPairingCookie rolls back
    // memory & throws; migrateLegacyPairingCookies counts failedHosts (NOT completed!), retries on next boot,
    // and abandons after 3 consecutive failures without leaking raw secrets.
    const userDataPersistFail = path.join(dir, "ud-persist-fail");
    const persistKnownHosts = path.join(dir, "console-persist", "remote", "known-hosts.json");
    fs.mkdirSync(userDataPersistFail, { recursive: true });
    fs.mkdirSync(path.dirname(persistKnownHosts), { recursive: true });
    fs.writeFileSync(persistKnownHosts, JSON.stringify({
      version: 1,
      hosts: [
        { id: "persist-host", label: "Persist", origin: "https://persist.local:8443", hostname: "persist.local", port: 8443, fingerprint: FP_A },
      ],
    }), "utf8");
    const futureEpochSec = Math.floor(Date.now() / 1000) + 86_400;
    const PERSIST_SECRET = "STRICT_PERSIST_SECRET_99";
    let failEncrypt = true;
    const flakyCipher: SafeStorageLike = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => {
        if (failEncrypt) throw new Error(`DISK_OR_KEYCHAIN_ERR:${s}`);
        return Buffer.from(s, "utf8");
      },
      decryptString: (b) => b.toString("utf8"),
    };
    const persistLogs: string[] = [];
    const regPersistFail = createConnectionRegistry({
      statePath: path.join(userDataPersistFail, "desktop-connections.json"),
      cookiesPath: path.join(userDataPersistFail, "desktop-relay-cookies.json"),
      knownHostsPath: persistKnownHosts,
      cookieCipher: createSafeStorageCookieCipher(flakyCipher),
      log: (m) => persistLogs.push(m),
    });
    const readPersistCookie = async (): Promise<readonly LegacyCookieLike[]> => [
      { name: "fleet_console_pairing_8443", value: PERSIST_SECRET, secure: true, hostOnly: true, path: "/", domain: "persist.local", expirationDate: futureEpochSec },
    ];
    const p1 = await migrateLegacyPairingCookies({
      userDataDir: userDataPersistFail,
      knownHostsPath: persistKnownHosts,
      registry: regPersistFail,
      readLegacyCookies: readPersistCookie,
      log: (m) => persistLogs.push(m),
    });
    expect(p1).toEqual({ status: "failed", attempts: 1, failedHosts: 1, migratedCount: 0, migratedIds: [] });
    // Cookie was rolled back in memory and marker is failed (NOT completed).
    expect(regPersistFail.snapshotRequestCredentials("persist-host")?.cookieHeader).toBeNull();
    expect(JSON.parse(fs.readFileSync(path.join(userDataPersistFail, "desktop-legacy-cookie-migration.json"), "utf8")).status).toBe("failed");
    expect(persistLogs.join("\n")).not.toContain(PERSIST_SECRET);
    expect(persistLogs.join("\n")).not.toContain("DISK_OR_KEYCHAIN_ERR");

    // Attempt 2 recovers when persistence succeeds -> cookie persisted and marker stamped completed.
    failEncrypt = false;
    const p2 = await migrateLegacyPairingCookies({
      userDataDir: userDataPersistFail,
      knownHostsPath: persistKnownHosts,
      registry: regPersistFail,
      readLegacyCookies: readPersistCookie,
      log: (m) => persistLogs.push(m),
    });
    expect(p2).toEqual({ status: "migrated", inspectedHosts: 1, migratedCount: 1, migratedIds: ["persist-host"] });
    expect(regPersistFail.snapshotRequestCredentials("persist-host")?.cookieHeader).toBe(`fleet_console_pairing_8443=${PERSIST_SECRET}`);
    expect(JSON.parse(fs.readFileSync(path.join(userDataPersistFail, "desktop-legacy-cookie-migration.json"), "utf8")).status).toBe("completed");

    // 3 consecutive persist failures -> abandoned on 3rd boot.
    const userDataPersistAbandon = path.join(dir, "ud-persist-abandon");
    fs.mkdirSync(userDataPersistAbandon, { recursive: true });
    failEncrypt = true;
    const regPersistAbandon = createConnectionRegistry({
      statePath: path.join(userDataPersistAbandon, "desktop-connections.json"),
      cookiesPath: path.join(userDataPersistAbandon, "desktop-relay-cookies.json"),
      knownHostsPath: persistKnownHosts,
      cookieCipher: createSafeStorageCookieCipher(flakyCipher),
    });
    expect((await migrateLegacyPairingCookies({ userDataDir: userDataPersistAbandon, knownHostsPath: persistKnownHosts, registry: regPersistAbandon, readLegacyCookies: readPersistCookie })).status).toBe("failed");
    expect((await migrateLegacyPairingCookies({ userDataDir: userDataPersistAbandon, knownHostsPath: persistKnownHosts, registry: regPersistAbandon, readLegacyCookies: readPersistCookie })).status).toBe("failed");
    expect(await migrateLegacyPairingCookies({ userDataDir: userDataPersistAbandon, knownHostsPath: persistKnownHosts, registry: regPersistAbandon, readLegacyCookies: readPersistCookie })).toEqual({ status: "abandoned", attempts: 3 });

    // Read failure redaction + abandon after 3 consecutive read failures.
    const userDataReadFail = path.join(dir, "ud-read-fail");
    const readFailKnownHosts = path.join(dir, "console-read-fail", "remote", "known-hosts.json");
    fs.mkdirSync(userDataReadFail, { recursive: true });
    fs.mkdirSync(path.dirname(readFailKnownHosts), { recursive: true });
    fs.writeFileSync(readFailKnownHosts, JSON.stringify({
      version: 1,
      hosts: [
        { id: "err-host", label: "Err", origin: "https://err.local:8443", hostname: "err.local", port: 8443, fingerprint: FP_A },
      ],
    }), "utf8");
    const regErr = createConnectionRegistry({
      statePath: path.join(userDataReadFail, "desktop-connections.json"),
      cookiesPath: path.join(userDataReadFail, "desktop-relay-cookies.json"),
      knownHostsPath: readFailKnownHosts,
    });
    const logs: string[] = [];
    let failCalls = 0;
    const failingRead = async (): Promise<readonly LegacyCookieLike[]> => {
      failCalls += 1;
      throw new Error("OSCrypt failed with RAW_SECRET_IN_ERROR_42");
    };
    expect((await migrateLegacyPairingCookies({ userDataDir: userDataReadFail, knownHostsPath: readFailKnownHosts, registry: regErr, readLegacyCookies: failingRead, log: (m) => logs.push(m) })).status).toBe("failed");
    expect((await migrateLegacyPairingCookies({ userDataDir: userDataReadFail, knownHostsPath: readFailKnownHosts, registry: regErr, readLegacyCookies: failingRead, log: (m) => logs.push(m) })).status).toBe("failed");
    expect((await migrateLegacyPairingCookies({ userDataDir: userDataReadFail, knownHostsPath: readFailKnownHosts, registry: regErr, readLegacyCookies: failingRead, log: (m) => logs.push(m) })).status).toBe("abandoned");
    expect(failCalls).toBe(3);

    // 4th boot skips immediately without calling readLegacyCookies again.
    expect((await migrateLegacyPairingCookies({ userDataDir: userDataReadFail, knownHostsPath: readFailKnownHosts, registry: regErr, readLegacyCookies: failingRead, log: (m) => logs.push(m) })).status).toBe("abandoned");
    expect(failCalls).toBe(3);
    expect(logs.join("\n")).not.toContain("RAW_SECRET_IN_ERROR_42");
    expect(logs.join("\n")).not.toContain("err.local");
  });
});

describe("remote shell capability publisher (PUT /api/v1/desktop/shell over relay)", () => {
  it("publishes capabilities with exact Origin, Electron UA, and zero lock token on add/join/rejoin/reopen, stops on close, and clears on forget", async () => {
    const HOME_ORIGIN = "http://127.0.0.1:4173";
    const APP_VERSION = "0.50.0-test";
    const PAIRING_SECRET = "pair-secret-remote-cap-999";
    let sessionSeq = 0;

    interface ObservedShellPut {
      readonly origin: string | undefined;
      readonly userAgent: string | undefined;
      readonly cookie: string | undefined;
      readonly authorization: string | undefined;
      readonly ownerHeader: string | undefined;
      readonly body: Record<string, unknown>;
    }
    const shellPuts: ObservedShellPut[] = [];
    const desktopShellsBySession = new Map<string, Record<string, unknown>>();

    const remoteServer = await startHttpsTestServer(CERT_A, KEY_A, FP_A, (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8");
        if (req.url === "/api/v1/join" && req.method === "POST") {
          sessionSeq += 1;
          const handle = `SES_HANDLE_${sessionSeq}`;
          res.writeHead(200, {
            "Content-Type": "application/json",
            "Set-Cookie": [
              `fleet_console_session_${remoteServer.port}=${handle}; HttpOnly; Secure; SameSite=Strict; Path=/`,
              `fleet_console_pairing_${remoteServer.port}=${PAIRING_SECRET}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=31536000`,
            ],
          });
          res.end(JSON.stringify({ access: "full" }));
          return;
        }

        if (req.url === DESKTOP_SHELL_PATH && req.method === "PUT") {
          const cookieHeader = typeof req.headers.cookie === "string" ? req.headers.cookie : undefined;
          const match = cookieHeader?.match(new RegExp(`fleet_console_session_${remoteServer.port}=([^;]+)`, "u"));
          const sessionHandle = match?.[1] ?? null;
          if (!sessionHandle || req.headers.origin !== remoteServer.origin) {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "unauthorized" }));
            return;
          }
          const parsed = JSON.parse(rawBody) as Record<string, unknown>;
          shellPuts.push({
            origin: typeof req.headers.origin === "string" ? req.headers.origin : undefined,
            userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : undefined,
            cookie: cookieHeader,
            authorization: typeof req.headers.authorization === "string" ? req.headers.authorization : undefined,
            ownerHeader: typeof req.headers[DESKTOP_BROWSER_OWNER_HEADER] === "string"
              ? req.headers[DESKTOP_BROWSER_OWNER_HEADER]
              : undefined,
            body: parsed,
          });
          if (parsed.homeOrigin === null) {
            desktopShellsBySession.delete(sessionHandle);
          } else {
            desktopShellsBySession.set(sessionHandle, parsed);
          }
          res.writeHead(204);
          res.end();
          return;
        }

        res.writeHead(404);
        res.end();
      });
    });

    const dir = makeTempDir();
    const logs: string[] = [];
    const registry = createConnectionRegistry({
      statePath: path.join(dir, "connections.json"),
      cookiesPath: path.join(dir, "cookies.json"),
    });
    const relayUserAgent = "FleetDesktop Electron/43.1.0";
    const relay = createConnectionRelay({
      registry,
      userAgent: relayUserAgent,
    });
    const publisher = createRemoteShellPublisher({
      registry,
      relayHandler: relay.handler,
      getHomeOrigin: () => HOME_ORIGIN,
      appVersion: APP_VERSION,
      capabilities: DESKTOP_SHELL_CAPABILITIES,
      userAgent: relayUserAgent,
      log: (msg) => logs.push(msg),
    });
    const joinExecutor = createConnectionJoinExecutor({
      registry,
      relay,
      confirmIdentity: async () => {},
      confirmApproval: async () => true,
      onJoined: async (id, reason) => {
        await publisher.onJoined(id, reason);
      },
      onBeforeForget: (connection, cookieHeader) => {
        publisher.clearOnForget(
          connection.id,
          connection.origin && connection.fingerprint
            ? {
              origin: connection.origin,
              fingerprint: connection.fingerprint,
              closed: connection.closed,
              cookieHeader,
            }
            : null,
        );
      },
      onConnectionTeardown: (id) => {
        publisher.stopConnection(id);
      },
    });

    try {
      // 1) Initial pairing (add) publishes capabilities to session handle SES_HANDLE_1.
      const link = encodeAccessLink({
        endpoint: remoteServer.origin,
        token: VALID_GRANT_TOKEN,
        fingerprint: FP_A,
        label: "Remote Cap Host",
      });
      const added = await joinExecutor.add(link);
      expect(added.ok).toBe(true);
      if (!added.ok) return;
      const connId = added.id;

      expect(shellPuts).toHaveLength(1);
      expect(desktopShellsBySession.get("SES_HANDLE_1")).toEqual({
        homeOrigin: HOME_ORIGIN,
        version: APP_VERSION,
        capabilities: DESKTOP_SHELL_CAPABILITIES,
      });

      // 2) First open join -> new session handle SES_HANDLE_2 MUST be published.
      expect(await joinExecutor.join(connId, "open")).toEqual({ kind: "joined", access: "full" });
      expect(shellPuts).toHaveLength(2);
      expect(desktopShellsBySession.get("SES_HANDLE_2")?.capabilities).toContain("browser-remote-control");

      // 3) Session recovery re-join ("session-lost") -> new session handle SES_HANDLE_3 MUST be published.
      expect(await joinExecutor.join(connId, "session-lost")).toEqual({ kind: "joined", access: "full" });
      expect(shellPuts).toHaveLength(3);
      expect(desktopShellsBySession.get("SES_HANDLE_3")?.capabilities).toContain("browser-remote-control");

      // 4) Closing the connection stops all publishing; closed connections NEVER receive PUT.
      joinExecutor.setClosed(connId, true);
      expect(await publisher.onJoined(connId, "open")).toBe("stopped");
      publisher.onHomeOriginChanged("http://127.0.0.1:4999");
      await publisher.whenIdle();
      expect(shellPuts).toHaveLength(3);

      // 5) Reopening ("reopen") -> new session handle SES_HANDLE_4 MUST be published.
      expect(await joinExecutor.join(connId, "reopen")).toEqual({ kind: "joined", access: "full" });
      expect(shellPuts).toHaveLength(4);
      expect(desktopShellsBySession.get("SES_HANDLE_4")?.capabilities).toContain("browser-remote-control");

      // Verify exact Origin, Electron UA, cookies, and ZERO lock tokens / owner headers on all 4 publishes.
      for (let i = 0; i < 4; i += 1) {
        const put = shellPuts[i]!;
        expect(put.origin).toBe(remoteServer.origin);
        expect(put.userAgent).toBe(relayUserAgent);
        expect(put.userAgent).toMatch(/\bElectron\//u);
        expect(put.cookie).toContain(`fleet_console_session_${remoteServer.port}=SES_HANDLE_${i + 1}`);
        expect(put.authorization).toBeUndefined();
        expect(put.ownerHeader).toBeUndefined();
      }

      // 6) Forgetting an open connection sends non-blocking best-effort { homeOrigin: null } to clear remote shell.
      await joinExecutor.forget(connId);
      await vi.waitFor(() => {
        expect(shellPuts).toHaveLength(5);
      }, { timeout: 2_000 });
      expect(shellPuts[4]).toMatchObject({
        origin: remoteServer.origin,
        userAgent: relayUserAgent,
        authorization: undefined,
        ownerHeader: undefined,
        body: { homeOrigin: null },
      });
      expect(desktopShellsBySession.has("SES_HANDLE_4")).toBe(false);

      // 7) Log redaction: never log sent values, cookies, origins, or raw errors.
      const combinedLogs = logs.join("\n");
      expect(combinedLogs).not.toContain(HOME_ORIGIN);
      expect(combinedLogs).not.toContain(remoteServer.origin);
      expect(combinedLogs).not.toContain(APP_VERSION);
      expect(combinedLogs).not.toContain("browser-remote-control");
      expect(combinedLogs).not.toContain(PAIRING_SECRET);
      expect(combinedLogs).not.toContain("SES_HANDLE_");
    } finally {
      publisher.dispose();
      relay.dispose();
    }
  });

  it("falls back on 400 without capabilities (even if 400 sets a cookie), treats 401/403 as terminal per joinEpoch, and deduplicates backoff logs until closed", async () => {
    const HOME_ORIGIN = "http://127.0.0.1:4174";
    const APP_VERSION = "0.50.0-fallback";
    type ServerMode = "legacy-no-caps" | "legacy-home-only" | "unauthorized-401" | "forbidden-403" | "accept-204" | "server-503";
    let mode: ServerMode = "legacy-no-caps";
    const receivedBodies: Record<string, unknown>[] = [];
    let sessionSeq = 0;

    const remoteServer = await startHttpsTestServer(CERT_A, KEY_A, FP_A, (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8");
        if (req.url === "/api/v1/join" && req.method === "POST") {
          sessionSeq += 1;
          res.writeHead(200, {
            "Content-Type": "application/json",
            "Set-Cookie": [
              `fleet_console_session_${remoteServer.port}=FB_SES_${sessionSeq}; HttpOnly; Secure; SameSite=Strict; Path=/`,
              `fleet_console_pairing_${remoteServer.port}=FB_PAIR; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=31536000`,
            ],
          });
          res.end(JSON.stringify({ access: "full" }));
          return;
        }

        if (req.url === DESKTOP_SHELL_PATH && req.method === "PUT") {
          const parsed = JSON.parse(rawBody) as Record<string, unknown>;
          receivedBodies.push(parsed);
          if (mode === "legacy-no-caps") {
            if ("capabilities" in parsed) {
              // Simulate a legacy Console returning 400 AND rotating a cookie header simultaneously.
              res.writeHead(400, {
                "Content-Type": "application/json",
                "Set-Cookie": `fleet_console_session_${remoteServer.port}=FB_SES_${sessionSeq}_ROT; HttpOnly; Secure; SameSite=Strict; Path=/`,
              });
              res.end(JSON.stringify({ error: "invalid_desktop_shell" }));
              return;
            }
            res.writeHead(204);
            res.end();
            return;
          }
          if (mode === "legacy-home-only") {
            if ("capabilities" in parsed || "version" in parsed) {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: "invalid_desktop_shell" }));
              return;
            }
            res.writeHead(204);
            res.end();
            return;
          }
          if (mode === "unauthorized-401") {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "SECRET_RAW_401_BODY" }));
            return;
          }
          if (mode === "forbidden-403") {
            res.writeHead(403, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "monitoring_read_only", detail: "SECRET_RAW_403_BODY" }));
            return;
          }
          if (mode === "accept-204") {
            res.writeHead(204);
            res.end();
            return;
          }
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "SECRET_RAW_503_BODY" }));
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });

    const dir = makeTempDir();
    const logs: string[] = [];
    const scheduled: Array<{ readonly delayMs: number; readonly fn: () => void; cancelled: boolean }> = [];
    let fakeNow = 1_000;
    const registry = createConnectionRegistry({
      statePath: path.join(dir, "connections.json"),
      cookiesPath: path.join(dir, "cookies.json"),
    });
    const relay = createConnectionRelay({
      registry,
      userAgent: "FleetDesktop Electron/43.1.0",
    });
    const publisher = createRemoteShellPublisher({
      registry,
      relayHandler: relay.handler,
      getHomeOrigin: () => HOME_ORIGIN,
      appVersion: APP_VERSION,
      capabilities: DESKTOP_SHELL_CAPABILITIES,
      publishTimeoutMs: 0,
      failureBackoffBaseMs: 30_000,
      failureBackoffMaxMs: 300_000,
      now: () => fakeNow,
      setTimeout: ((fn: () => void, delayMs = 0) => {
        const entry = { delayMs, fn, cancelled: false };
        scheduled.push(entry);
        return entry as unknown as ReturnType<typeof setTimeout>;
      }) as typeof globalThis.setTimeout,
      clearTimeout: ((handle: ReturnType<typeof setTimeout>) => {
        const entry = handle as unknown as { cancelled?: boolean } | null;
        if (entry) entry.cancelled = true;
      }) as typeof globalThis.clearTimeout,
      log: (msg) => logs.push(msg),
    });
    const joinExecutor = createConnectionJoinExecutor({
      registry,
      relay,
      confirmIdentity: async () => {},
      confirmApproval: async () => true,
      joinBudget: { capacity: 10, refillPerSecond: 10 },
      onJoined: async (id, reason) => {
        await publisher.onJoined(id, reason);
      },
      onConnectionTeardown: (id) => {
        publisher.stopConnection(id);
      },
    });

    try {
      const { connection } = registry.upsertRemote({
        origin: remoteServer.origin,
        hostname: "127.0.0.1",
        port: remoteServer.port,
        fingerprint: FP_A,
        label: "Legacy Remote",
      });
      await registry.seedCookiesIfEmpty(connection.id, [
        { name: `fleet_console_pairing_${remoteServer.port}`, value: "FB_PAIR" },
      ]);

      // 1) 400 on capabilities -> retries with { homeOrigin, version } and succeeds.
      expect(await joinExecutor.join(connection.id, "open")).toEqual({ kind: "joined", access: "full" });
      expect(receivedBodies).toEqual([
        { homeOrigin: HOME_ORIGIN, version: APP_VERSION, capabilities: DESKTOP_SHELL_CAPABILITIES },
        { homeOrigin: HOME_ORIGIN, version: APP_VERSION },
      ]);

      // 2) 400 on capabilities AND version -> falls back to { homeOrigin }.
      receivedBodies.length = 0;
      mode = "legacy-home-only";
      expect(await joinExecutor.join(connection.id, "session-lost")).toEqual({ kind: "joined", access: "full" });
      expect(receivedBodies).toEqual([
        { homeOrigin: HOME_ORIGIN, version: APP_VERSION, capabilities: DESKTOP_SHELL_CAPABILITIES },
        { homeOrigin: HOME_ORIGIN, version: APP_VERSION },
        { homeOrigin: HOME_ORIGIN },
      ]);

      // 3) 401 is NOT an error: join succeeds, no backoff retry timer scheduled, raw error omitted from logs.
      receivedBodies.length = 0;
      mode = "unauthorized-401";
      expect(await joinExecutor.join(connection.id, "session-lost")).toEqual({ kind: "joined", access: "full" });
      expect(receivedBodies).toHaveLength(1);
      expect(scheduled.filter((s) => !s.cancelled)).toHaveLength(0);

      // 3b) 403 (e.g. monitoring_read_only) is terminal for this joinEpoch: 0 retries, 1 log, no retry on homeOrigin change,
      //     and publishes again once a subsequent join starts a new joinEpoch.
      receivedBodies.length = 0;
      logs.length = 0;
      mode = "forbidden-403";
      expect(await joinExecutor.join(connection.id, "session-lost")).toEqual({ kind: "joined", access: "full" });
      expect(receivedBodies).toHaveLength(1);
      expect(scheduled.filter((s) => !s.cancelled)).toHaveLength(0);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain("outcome=forbidden");
      expect(logs[0]).not.toContain("SECRET_RAW_403_BODY");
      publisher.onHomeOriginChanged("http://127.0.0.1:4190");
      await publisher.whenIdle(connection.id);
      expect(receivedBodies).toHaveLength(1);
      expect(scheduled.filter((s) => !s.cancelled)).toHaveLength(0);

      // New join epoch retries publishing and succeeds when server accepts 204.
      mode = "accept-204";
      expect(await joinExecutor.join(connection.id, "session-lost")).toEqual({ kind: "joined", access: "full" });
      expect(receivedBodies).toHaveLength(2);

      // 4) 503 failure -> schedules 30s backoff, logs once; retry fails with 60s backoff and does NOT duplicate log.
      receivedBodies.length = 0;
      logs.length = 0;
      mode = "server-503";
      expect(await joinExecutor.join(connection.id, "session-lost")).toEqual({ kind: "joined", access: "full" });
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain("outcome=rejected");
      expect(logs[0]).toContain("retryAfterMs=30000");
      expect(scheduled).toHaveLength(1);
      expect(scheduled[0]!.delayMs).toBe(30_000);

      // Fire first backoff retry -> still 503 -> doubles backoff to 60s, still only 1 failure log line.
      fakeNow += 30_000;
      scheduled[0]!.fn();
      await publisher.whenIdle(connection.id);
      expect(receivedBodies).toHaveLength(2);
      expect(logs).toHaveLength(1);
      expect(scheduled).toHaveLength(2);
      expect(scheduled[1]!.delayMs).toBe(60_000);

      // Closing the connection cancels the pending 60s retry timer immediately.
      joinExecutor.setClosed(connection.id, true);
      expect(scheduled[1]!.cancelled).toBe(true);
      expect(logs.join("\n")).not.toContain("SECRET_RAW_401_BODY");
      expect(logs.join("\n")).not.toContain("SECRET_RAW_503_BODY");
      expect(logs.join("\n")).not.toContain(HOME_ORIGIN);
    } finally {
      publisher.dispose();
      relay.dispose();
    }
  });

  it("defers publishing until homeOrigin is ready and keeps forget non-blocking even when remote hangs", async () => {
    let homeOrigin: string | null = null;
    const shellPuts: Record<string, unknown>[] = [];
    let hangNullPublish = false;
    const hungResponses: http.ServerResponse[] = [];

    const remoteServer = await startHttpsTestServer(CERT_A, KEY_A, FP_A, (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8");
        if (req.url === "/api/v1/join" && req.method === "POST") {
          res.writeHead(200, {
            "Content-Type": "application/json",
            "Set-Cookie": [
              `fleet_console_session_${remoteServer.port}=DEFER_SES_1; HttpOnly; Secure; SameSite=Strict; Path=/`,
              `fleet_console_pairing_${remoteServer.port}=DEFER_PAIR; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=31536000`,
            ],
          });
          res.end(JSON.stringify({ access: "full" }));
          return;
        }
        if (req.url === DESKTOP_SHELL_PATH && req.method === "PUT") {
          const parsed = JSON.parse(rawBody) as Record<string, unknown>;
          shellPuts.push(parsed);
          if (parsed.homeOrigin === null && hangNullPublish) {
            hungResponses.push(res);
            return;
          }
          res.writeHead(204);
          res.end();
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });

    const dir = makeTempDir();
    const registry = createConnectionRegistry({
      statePath: path.join(dir, "connections.json"),
      cookiesPath: path.join(dir, "cookies.json"),
    });
    const relay = createConnectionRelay({
      registry,
      userAgent: "FleetDesktop Electron/43.1.0",
    });
    const publisher = createRemoteShellPublisher({
      registry,
      relayHandler: relay.handler,
      getHomeOrigin: () => homeOrigin,
      appVersion: "0.50.0",
      userAgent: "FleetDesktop Electron/43.1.0",
      clearTimeoutMs: 5_000,
    });
    const joinExecutor = createConnectionJoinExecutor({
      registry,
      relay,
      confirmIdentity: async () => {},
      confirmApproval: async () => true,
      onJoined: async (id, reason) => {
        await publisher.onJoined(id, reason);
      },
      onBeforeForget: (connection, cookieHeader) => {
        publisher.clearOnForget(
          connection.id,
          connection.origin && connection.fingerprint
            ? {
              origin: connection.origin,
              fingerprint: connection.fingerprint,
              closed: connection.closed,
              cookieHeader,
            }
            : null,
        );
      },
      onConnectionTeardown: (id) => {
        publisher.stopConnection(id);
      },
    });

    try {
      const { connection } = registry.upsertRemote({
        origin: remoteServer.origin,
        hostname: "127.0.0.1",
        port: remoteServer.port,
        fingerprint: FP_A,
        label: "Deferred Remote",
      });
      await registry.seedCookiesIfEmpty(connection.id, [
        { name: `fleet_console_pairing_${remoteServer.port}`, value: "DEFER_PAIR" },
      ]);

      // Join while homeOrigin is still null -> sends 0 PUTs (never publishes null homeOrigin on join).
      expect(await joinExecutor.join(connection.id, "open")).toEqual({ kind: "joined", access: "full" });
      expect(shellPuts).toHaveLength(0);

      // Once homeOrigin becomes known, publisher immediately sends capabilities.
      homeOrigin = "http://127.0.0.1:4199";
      publisher.onHomeOriginChanged(homeOrigin);
      await publisher.whenIdle(connection.id);
      expect(shellPuts).toEqual([
        { homeOrigin: "http://127.0.0.1:4199", version: "0.50.0", capabilities: DESKTOP_SHELL_CAPABILITIES },
      ]);

      // Forget returns immediately even if remote hangs on the best-effort { homeOrigin: null } PUT.
      hangNullPublish = true;
      const t0 = Date.now();
      await joinExecutor.forget(connection.id);
      expect(Date.now() - t0).toBeLessThan(1_000);
      expect(registry.get(connection.id)).toBeNull();
    } finally {
      publisher.dispose();
      relay.dispose();
      for (const r of hungResponses) {
        if (!r.writableEnded) r.destroy();
      }
    }
  });

  it("emits narrow companion appearance invalidation ONLY on 2xx exact-PUT responses carrying the matching marker header", async () => {
    const dir = makeTempDir();
    let nextHomePlan: { readonly status: number; readonly marker?: string | undefined } = { status: 200 };
    const receivedHomeBodies: Array<{ readonly url: string; readonly method: string; readonly byteLength: number; readonly body: string }> = [];

    const readBody = (req: http.IncomingMessage): Promise<Buffer> =>
      new Promise((resolve) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => resolve(Buffer.concat(chunks)));
      });

    const homeServer = await startHttpTestServer((req, res) => {
      void readBody(req).then((buf) => {
        receivedHomeBodies.push({
          url: req.url ?? "",
          method: req.method ?? "GET",
          byteLength: buf.byteLength,
          body: buf.toString("utf8"),
        });
        const plan = nextHomePlan;
        nextHomePlan = { status: 200 };
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (plan.marker !== undefined) {
          headers[COMPANION_APPEARANCE_INVALIDATED_HEADER] = plan.marker;
        }
        res.writeHead(plan.status, headers);
        res.end(JSON.stringify({ ok: plan.status >= 200 && plan.status < 300 }));
      });
    });

    const secondaryCredentials: unknown[] = [];
    const secondaryServer = await startHttpTestServer((req, res) => {
      secondaryCredentials.push([req.headers[LOCAL_KEY_HEADER], req.headers.authorization]);
      void readBody(req).then(() => {
        res.writeHead(200, {
          "Content-Type": "application/json",
          [COMPANION_APPEARANCE_INVALIDATED_HEADER]: req.url?.endsWith("/api/v1/avatars") ? "avatars" : "avatarFuzz",
        });
        res.end(JSON.stringify({ ok: true }));
      });
    });

    const registry = createConnectionRegistry({
      statePath: path.join(dir, "desktop-connections.json"),
      cookiesPath: path.join(dir, "desktop-relay-cookies.json"),
      knownHostsPath: path.join(dir, "known-hosts.json"),
    });
    registry.registerHome({ origin: homeServer.origin, label: "Home" });
    // 토큰을 요구하는 관리 Console: 중계가 입장 헤더로만 싣고, 관리 권한이 되는 Authorization으로는 싣지 않는다.
    registry.syncManagedTargets([
      { managedKey: "wsl:secondary", label: "WSL", origin: secondaryServer.origin, localKey: "lock-token" },
    ]);
    const secondaryId = registry.findByManagedKey("wsl:secondary")!.id;

    const invalidations: Array<{ readonly kind: CompanionAppearanceInvalidationKind; readonly connectionId: string | undefined }> = [];
    const relay = createConnectionRelay({
      registry,
      onCompanionAppearanceInvalidated: (kind, connectionId) => invalidations.push({ kind, connectionId }),
    });
    const protocolHandler = createDesktopAppProtocolHandler({
      screenDistDir: dir,
      relayHandler: relay.handler,
    });

    const sendJson = (connectionId: string, contractPath: string, method: "GET" | "PUT", body?: unknown) =>
      protocolHandler(
        new Request(`${DESKTOP_APP_ORIGIN}/s/${connectionId}${contractPath}`, {
          method,
          ...(body !== undefined
            ? {
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
              }
            : {}),
        }),
      );

    try {
      // 1. Successful home avatarFuzz PUT with matching marker header invalidates "avatarFuzz",
      // forwards large (>128 KiB) body without buffering cap, and strips the internal marker from renderer response.
      const largePayload = { avatarFuzz: 0.7, pad: "x".repeat(140 * 1024) };
      nextHomePlan = { status: 200, marker: "avatarFuzz" };
      const fuzzOk = await sendJson(HOME_CONNECTION_ID, "/api/v1/settings/global", "PUT", largePayload);
      expect(fuzzOk.status).toBe(200);
      expect(fuzzOk.headers.get(COMPANION_APPEARANCE_INVALIDATED_HEADER)).toBeNull();
      expect(invalidations).toEqual([{ kind: "avatarFuzz", connectionId: undefined }]);
      expect(receivedHomeBodies.at(-1)!.byteLength).toBeGreaterThan(128 * 1024);
      expect(JSON.parse(receivedHomeBodies.at(-1)!.body)).toEqual(largePayload);

      // 2. Successful home commodore avatar PUT with matching marker header invalidates "avatars" for home and strips the marker.
      nextHomePlan = { status: 200, marker: "avatars" };
      const avatarsOk = await sendJson(HOME_CONNECTION_ID, "/api/v1/avatars", "PUT", {
        mode: "set",
        key: "theater:commodore:cmd-1",
        base: 17,
        tone: null,
      });
      expect(avatarsOk.status).toBe(200);
      expect(avatarsOk.headers.get(COMPANION_APPEARANCE_INVALIDATED_HEADER)).toBeNull();
      expect(invalidations).toEqual([
        { kind: "avatarFuzz", connectionId: undefined },
        { kind: "avatars", connectionId: HOME_CONNECTION_ID },
      ]);

      // 3. Excluded: 2xx home PUT WITHOUT marker header (same value / filtered claim / unrelated settings / non-commodore).
      nextHomePlan = { status: 200 };
      expect((await sendJson(HOME_CONNECTION_ID, "/api/v1/settings/global", "PUT", { theme: "light" })).status).toBe(200);
      nextHomePlan = { status: 200 };
      expect((await sendJson(HOME_CONNECTION_ID, "/api/v1/avatars", "PUT", { mode: "claim", entries: [{ key: "objective:o1", base: 2 }] })).status).toBe(200);

      // 4. Excluded: non-2xx home PUT even if marker header is present.
      nextHomePlan = { status: 500, marker: "avatarFuzz" };
      expect((await sendJson(HOME_CONNECTION_ID, "/api/v1/settings/global", "PUT", { avatarFuzz: 0.4 })).status).toBe(500);
      nextHomePlan = { status: 403, marker: "avatars" };
      expect((await sendJson(HOME_CONNECTION_ID, "/api/v1/avatars", "PUT", { mode: "set", key: "theater:commodore:cmd-1", base: 16, tone: null })).status).toBe(403);

      // 5. Excluded: mismatched marker kind or wrong contract path on home PUT.
      nextHomePlan = { status: 200, marker: "avatars" };
      expect((await sendJson(HOME_CONNECTION_ID, "/api/v1/settings/global", "PUT", { avatarFuzz: 0.5 })).status).toBe(200);
      nextHomePlan = { status: 200, marker: "avatarFuzz" };
      expect((await sendJson(HOME_CONNECTION_ID, "/api/v1/avatars", "PUT", { mode: "set", key: "theater:commodore:cmd-1", base: 16, tone: null })).status).toBe(200);
      nextHomePlan = { status: 200, marker: "avatarFuzz" };
      expect((await sendJson(HOME_CONNECTION_ID, "/api/v1/objectives/records", "PUT", { ok: true })).status).toBe(200);

      // 6. Non-home connections: avatarFuzz stays home-only, while commodore avatars (direct and behind a machine tunnel) invalidate that connection.
      const remoteFuzz = await sendJson(secondaryId, "/api/v1/settings/global", "PUT", { avatarFuzz: 0.3 });
      expect(remoteFuzz.status).toBe(200);
      expect(remoteFuzz.headers.get(COMPANION_APPEARANCE_INVALIDATED_HEADER)).toBeNull();
      expect(secondaryCredentials).toEqual([["lock-token", undefined]]);
      const remoteAvatars = await sendJson(secondaryId, "/api/v1/avatars", "PUT", {
        mode: "set",
        key: "theater:commodore:cmd-1",
        base: 18,
        tone: null,
      });
      expect(remoteAvatars.status).toBe(200);
      expect(remoteAvatars.headers.get(COMPANION_APPEARANCE_INVALIDATED_HEADER)).toBeNull();
      const machineAvatars = await sendJson(secondaryId, "/api/v1/machines/m1/api/v1/avatars", "PUT", {
        mode: "set",
        key: "theater:commodore:cmd-2",
        base: 16,
        tone: null,
      });
      expect(machineAvatars.status).toBe(200);
      expect(machineAvatars.headers.get(COMPANION_APPEARANCE_INVALIDATED_HEADER)).toBeNull();

      // 7. Excluded: GET reads on home even if marker header is present.
      nextHomePlan = { status: 200, marker: "avatarFuzz" };
      expect((await sendJson(HOME_CONNECTION_ID, "/api/v1/settings/global", "GET")).status).toBe(200);
      nextHomePlan = { status: 200, marker: "avatars" };
      expect((await sendJson(HOME_CONNECTION_ID, "/api/v1/avatars", "GET")).status).toBe(200);

      expect(invalidations).toEqual([
        { kind: "avatarFuzz", connectionId: undefined },
        { kind: "avatars", connectionId: HOME_CONNECTION_ID },
        { kind: "avatars", connectionId: secondaryId },
        { kind: "avatars", connectionId: machineConnectionId(secondaryId, "m1") },
      ]);
    } finally {
      relay.dispose();
    }
  });
});
