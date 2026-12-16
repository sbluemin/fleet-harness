import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { object as credentialRecord } from "./windows.js";
import type { CredentialMethod } from "./types.js";

export interface CredentialResolverDeps {
  readonly home: string;
  readonly platform: NodeJS.Platform;
  readonly readBounded: typeof readBoundedFile;
  readonly keychain: (service: string) => Promise<string>;
  readonly version: () => Promise<string>;
}

export const MAX_CREDENTIAL_BYTES = 65_536;

// FIFO를 "r"로 열면 writer가 붙을 때까지 open 자체가 블록되어 뒤의 isFile 거부에 도달하지 못한다.
// POSIX에서는 O_NONBLOCK으로 열어 즉시 디스크립터를 받은 뒤 거부한다. Windows에는 이 플래그도
// 경로 네임스페이스상의 FIFO도 없으므로 기본 읽기 플래그를 그대로 쓴다.
const CREDENTIAL_OPEN_FLAGS = process.platform === "win32"
  ? fsConstants.O_RDONLY
  : fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | fsConstants.O_NOFOLLOW;

export async function readBoundedFile(filePath: string, maxBytes: number): Promise<string | null> {
  if ((await fs.lstat(filePath)).isSymbolicLink()) return null;
  const handle = await fs.open(filePath, CREDENTIAL_OPEN_FLAGS);
  try {
    const stat = await handle.stat();
    // Bound during I/O: a stalled network mount or non-regular path (for example, FIFO) must not wedge single-flight.
    if (!stat.isFile() || stat.size > maxBytes) return null;
    const buffer = Buffer.allocUnsafe(maxBytes + 1);
    let totalBytes = 0;
    while (totalBytes < buffer.byteLength) {
      const { bytesRead } = await handle.read(
        buffer,
        totalBytes,
        buffer.byteLength - totalBytes,
        totalBytes,
      );
      if (bytesRead === 0) break;
      totalBytes += bytesRead;
    }
    return totalBytes > maxBytes ? null : buffer.subarray(0, totalBytes).toString("utf8");
  } finally {
    await handle.close();
  }
}

export interface ClaudeCredentials {
  readonly accessToken: string;
  readonly expiresAt?: number;
  readonly subscriptionType?: string;
  /** Login-snapshot extra-usage multiplier, e.g. `default_claude_max_20x`. */
  readonly rateLimitTier?: string;
  readonly method: CredentialMethod;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function optionalEpoch(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function parseClaudeCredentialJson(raw: string, method: CredentialMethod): ClaudeCredentials | null {
  if (raw.length > MAX_CREDENTIAL_BYTES) return null;
  try {
    const parsed = credentialRecord(JSON.parse(raw));
    if (!parsed) return null;
    const oauth = credentialRecord(parsed.claudeAiOauth);
    const accessToken = optionalString(oauth?.accessToken ?? parsed.accessToken);
    if (!accessToken) return null;
    const rateLimitTier = optionalString(oauth?.rateLimitTier ?? parsed.rateLimitTier);
    return {
      accessToken,
      expiresAt: optionalEpoch(oauth?.expiresAt ?? parsed.expiresAt),
      subscriptionType: optionalString(oauth?.subscriptionType ?? parsed.subscriptionType),
      ...(rateLimitTier === undefined ? {} : { rateLimitTier }),
      method,
    };
  } catch {
    return null;
  }
}

export async function resolveClaudeCredentials(deps: CredentialResolverDeps): Promise<ClaudeCredentials | null> {
  if (!path.isAbsolute(deps.home)) throw new Error("Invalid Claude home");
  if (deps.platform === "darwin") {
    try {
      // Claude hashes the exact CLAUDE_CONFIG_DIR string, not the resolved file name.
      const suffix = createHash("sha256").update(deps.home).digest("hex").slice(0, 8);
      const raw = await deps.keychain(`Claude Code-credentials-${suffix}`);
      const credential = raw.length <= MAX_CREDENTIAL_BYTES
        ? parseClaudeCredentialJson(raw, "keychain")
        : null;
      if (credential) return credential;
    } catch {
      // The credentials file is the required macOS fallback.
    }
  }
  try {
    const raw = await deps.readBounded(path.join(deps.home, ".credentials.json"), MAX_CREDENTIAL_BYTES);
    return raw === null || raw.length > MAX_CREDENTIAL_BYTES ? null : parseClaudeCredentialJson(raw, "file");
  } catch {
    return null;
  }
}
