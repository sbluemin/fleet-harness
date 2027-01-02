import * as fs from "node:fs";
import * as path from "node:path";


// 파일 권한 상수
const SECURE_DIR_MODE = 0o700;
export const SECURE_FILE_MODE = 0o600;
// [LOW #11] O_NOFOLLOW: POSIX(darwin/linux)에서만 유효. Windows는 이 상수가 없어 0으로 폴백.
// 이 코드의 대상 플랫폼은 darwin/posix이며 Windows symlink 방어는 보장되지 않는다.
export const NOFOLLOW_FLAG: number = fs.constants.O_NOFOLLOW ?? 0;

/**
 * lstatSync wrapper — ENOENT는 null 반환, 그 외 에러는 throw
 */
export function safeLstat(targetPath: string): fs.Stats | null {
  try {
    return fs.lstatSync(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

/**
 * dirPath가 안전한 디렉터리(심볼릭링크 아님, 0o700)임을 보장한다.
 * 존재하지 않으면 생성, 심볼릭링크/비디렉터리면 throw.
 */
export function ensureSafeDirectory(dirPath: string): void {
  const stat = safeLstat(dirPath);
  if (stat) {
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error(`Unsafe Fleet directory: ${dirPath}`);
    }
    fs.chmodSync(dirPath, SECURE_DIR_MODE);
    return;
  }
  fs.mkdirSync(dirPath, { recursive: true, mode: SECURE_DIR_MODE });
  const created = safeLstat(dirPath);
  if (!created?.isDirectory() || created.isSymbolicLink()) {
    throw new Error(`Unsafe Fleet directory: ${dirPath}`);
  }
  fs.chmodSync(dirPath, SECURE_DIR_MODE);
}
