import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { ensureSafeDirectory, NOFOLLOW_FLAG, writeAtomicSync } from "@fleet-console/infra";
import { CONSOLE_DATA_FILES } from "@fleet-console/protocol/lifecycle/console-data";

const SERVER_ID_MODE = 0o600;
const MAX_SERVER_ID_BYTES = 128;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ExistingServerId =
  | { readonly kind: "valid"; readonly id: string }
  | { readonly kind: "missing" }
  | { readonly kind: "invalid" };

/**
 * 이 콘솔 데이터 슬롯의 영속 `server.id`를 읽거나 생성한다(계약 5절).
 *
 * - 정상 UUID 파일이 이미 있으면 절대 덮어쓰지 않고 그대로 반환한다.
 * - 파일이 없으면 `wx`(0600)로 배타 생성하고, 경합(`EEXIST`)이면 기존 파일을 다시 읽는다.
 * - 빈 파일·깨진 파일은 기동을 막지 않고 새 UUID로 원자 교체(`writeAtomicSync`, 0600)한다.
 */
export function ensureConsoleServerId(consoleDataDir: string): string {
  const filePath = path.join(consoleDataDir, CONSOLE_DATA_FILES.serverId);

  const existing = readExistingServerId(filePath);
  if (existing.kind === "valid") return existing.id;

  ensureSafeDirectory(consoleDataDir);

  let state: ExistingServerId = existing;
  if (state.kind === "missing") {
    const created = tryCreateExclusive(filePath);
    if (created.kind === "valid") return created.id;
    state = created;
  }

  if (state.kind === "missing") {
    // EEXIST 직후 파일이 사라진 경합에서도 바로 rename으로 덮어쓰지 않고 배타 생성을 한 번 더 시도한다.
    const retried = tryCreateExclusive(filePath);
    if (retried.kind === "valid") return retried.id;
    state = retried;
  }

  // 빈 파일·깨진 파일 복구: 교체 직전 한 번 더 확인해 정상 UUID가 생겼으면 그대로 반환한다.
  const beforeReplace = readExistingServerId(filePath);
  if (beforeReplace.kind === "valid") return beforeReplace.id;
  const replacement = crypto.randomUUID();
  writeAtomicSync(filePath, `${replacement}\n`, { mode: SERVER_ID_MODE });
  return replacement;
}

function tryCreateExclusive(filePath: string): ExistingServerId {
  const candidate = crypto.randomUUID();
  try {
    fs.writeFileSync(filePath, `${candidate}\n`, { encoding: "utf8", flag: "wx", mode: SERVER_ID_MODE });
    return { kind: "valid", id: candidate };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return readExistingServerId(filePath);
  }
}

function readExistingServerId(filePath: string): ExistingServerId {
  let fd: number | undefined;
  try {
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`Unsafe console server-id path: ${filePath}`);
    }
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | NOFOLLOW_FLAG);
    const opened = fs.fstatSync(fd);
    if (!opened.isFile()) {
      throw new Error(`Unsafe console server-id path: ${filePath}`);
    }
    if (opened.size > MAX_SERVER_ID_BYTES) {
      return { kind: "invalid" };
    }
    const raw = fs.readFileSync(fd, "utf8").trim();
    return UUID_PATTERN.test(raw) ? { kind: "valid", id: raw } : { kind: "invalid" };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { kind: "missing" };
    }
    throw error;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}
