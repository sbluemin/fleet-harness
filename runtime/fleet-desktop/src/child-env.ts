/**
 * Desktop 메인 프로세스가 자식 프로세스(사이드카·설치기)에 넘기는 환경 조정 유틸리티.
 *
 * 계약 R5(Desktop 메인은 `fleet-protocol`과 자기 패키지의 작업공간 코드만 가져온다)를 지키기 위해
 * `@fleet-console/process`에서 쓰던 두 함수(`withNodeSystemCa`, `prependPathEntries`)를 로컬에 둔다.
 */

const NODE_USE_SYSTEM_CA_ENV = "NODE_USE_SYSTEM_CA";
const POSIX_PATH_SEPARATOR = ":";
const WINDOWS_PATH_SEPARATOR = ";";

export interface PrependPathOptions {
  readonly platform?: NodeJS.Platform;
}

/**
 * Node v22.19.0+/v24.6.0+가 OS 신뢰 저장소의 CA를 함께 신뢰하도록 `NODE_USE_SYSTEM_CA=1`을 기본 주입한다.
 * 사용자가 명시한 값(`0` 포함, Windows의 대소문자 변형 `node_use_system_ca` 포함)은 덮어쓰지 않는다.
 */
export function withNodeSystemCa(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env };
  const hasExplicitValue = Object.keys(next).some((key) => key.toUpperCase() === NODE_USE_SYSTEM_CA_ENV);
  if (!hasExplicitValue) next[NODE_USE_SYSTEM_CA_ENV] = "1";
  return next;
}

/**
 * 실행 경로 앞쪽에 후보 디렉터리를 중복 제거해 붙인다.
 * Windows에서는 대소문자를 구분하지 않고 기존 `Path`/`PATH` 키 철자를 유지한다.
 */
export function prependPathEntries(
  env: NodeJS.ProcessEnv,
  entries: readonly string[],
  options: PrependPathOptions = {},
): NodeJS.ProcessEnv {
  const platform = options.platform ?? process.platform;
  const isWindows = platform === "win32";
  const pathKey = isWindows ? Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "Path" : "PATH";
  const existingPath = isWindows ? (env.Path ?? env.PATH) : env.PATH;
  const separator = isWindows ? WINDOWS_PATH_SEPARATOR : POSIX_PATH_SEPARATOR;
  const seen = new Set<string>();
  const pathEntries: string[] = [];
  for (const entry of [...entries, ...(existingPath?.split(separator) ?? [])]) {
    const trimmed = entry.trim();
    if (trimmed.length === 0) continue;
    const identity = isWindows ? trimmed.toLowerCase() : trimmed;
    if (seen.has(identity)) continue;
    seen.add(identity);
    pathEntries.push(trimmed);
  }
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) next[key] = value;
  }
  if (isWindows) {
    for (const key of Object.keys(next)) {
      if (key.toLowerCase() === "path") delete next[key];
    }
  }
  if (pathEntries.length > 0) next[pathKey] = pathEntries.join(separator);
  return next;
}
