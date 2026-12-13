import { isDesktopRecordCommand, isDesktopRecordReply, type DesktopRecordCommand, type DesktopRecordReply } from "./record.js";

// ---------- Computer Use 헬퍼 중계 ----------
//
// 컴퓨터 사용의 헬퍼(네이티브 바이너리)는 Console을 관리하는 Desktop이 띄우고 소유한다. 조작되는 기기는 언제나 그
// Desktop의 기기다. Console은 헬퍼를 직접 띄우지 않고, 헬퍼 프로세스의 표준 입출력만 이 통로로 주고받는다.
// 헬퍼와 나누는 JSON 프로토콜(hello·windows·snapshot·act·--platform·--paste-lease)은 그대로 Console이 말한다.
// Desktop은 헬퍼 중계 바이트를 해석하지 않는다. 별도 `record`는 hello에서 지원을 알린 Desktop에서만,
// Console이 고른 한 창에 고정해 자체 헬퍼와 인코더를 돌리고 최종 결과만 중계한다.
//
// 방향은 플릿 브라우저 통로와 같다(DESKTOP_BROWSER_EVENTS_PATH / DESKTOP_BROWSER_RELAY_PATH).
// 1. Desktop 메인 프로세스가 자기가 관리한다고 증명한 Console(홈·WSL)마다 `GET events?channel=<id>` SSE를 연다.
//    자격은 브라우저와 같다: `Authorization: Bearer <lock token>` + `DESKTOP_BROWSER_OWNER_HEADER: <owner id>`.
//    원격으로 보기만 하는 Console에는 연결하지 않는다 — 그 Console의 기기는 그쪽 Desktop이 조작한다.
// 2. Console은 스트림을 연 직후 `ready`를 보낸다. Desktop은 같은 channel로 `hello`를 relay에 POST한다.
//    Console은 hello를 받은 뒤에만 이 채널을 "연결됨"으로 친다. 새 채널이 열리면 옛 채널은 닫는다(관리 Desktop은 하나).
// 3. Console → Desktop: SSE `DESKTOP_COMPUTER_USE_EVENT` 데이터 한 건이 `DesktopComputerUseCommand` 하나다.
// 4. Desktop → Console: relay POST 본문 `DesktopComputerUseRelayBody`. 한 채널의 POST는 Desktop이 직렬로 보낸다
//    (순서 = 도착 순서). Console은 살아 있는 채널이 아닌 POST를 409로 거절한다.
// 5. 스트림이 끊기면 양쪽 모두 그 채널의 프로세스를 끝난 것으로 본다. Desktop은 헬퍼를 죽이고,
//    Console은 중계 중인 프로세스마다 `close(null)`을 낸다. Desktop은 백오프로 다시 연다.
//
// 옛 짝: 옛 Desktop은 이 경로를 열지 않는다 — 새 Console에는 관리 Desktop이 연결되지 않은 것으로 보인다.
// 옛 Console은 이 경로가 없다(404) — 새 Desktop은 느린 백오프로만 다시 묻고, 홈 Console에는 옛 env
// (FLEET_COMPUTER_USE_HELPER / FLEET_COMPUTER_USE_PLATFORM_VERSION)를 계속 넘긴다. 새 Console은 그 env를 읽지 않는다.

export const DESKTOP_COMPUTER_USE_EVENTS_PATH = "/api/v1/desktop/computer-use/events";
export const DESKTOP_COMPUTER_USE_RELAY_PATH = "/api/v1/desktop/computer-use/relay";
/** SSE 이벤트 이름. 데이터는 `DesktopComputerUseCommand` JSON 하나다. */
export const DESKTOP_COMPUTER_USE_EVENT = "desktop:computer-use";
/** 이 통로 자체의 판. hello 에 싣는다. 헬퍼 ABI 판(`platformVersion`)과 다르다. */
export const DESKTOP_COMPUTER_USE_RELAY_VERSION = 1;
/** relay POST 한 번의 본문 상한. 스냅샷 이미지·captureStill 답이 base64로 실린다. */
export const DESKTOP_COMPUTER_USE_RELAY_MAX_BYTES = 32 * 1024 * 1024;
/** Console이 SSE에 주석 줄을 보내는 주기. Desktop은 이 세 배 동안 아무것도 못 받으면 끊긴 것으로 본다. */
export const DESKTOP_COMPUTER_USE_HEARTBEAT_MS = 15_000;

/** 채널·프로세스 id 형식. Desktop이 채널을, Console이 프로세스 id를 만든다. */
export const DESKTOP_COMPUTER_USE_ID = /^[A-Za-z0-9_-]{1,64}$/u;

/**
 * Desktop이 헬퍼를 띄우는 방법. 인자는 Desktop이 모드에서 정한다 — Console은 임의 인자·env·경로를 보내지 않는다.
 * - `session`: 인자 없음. 오래 사는 JSON 줄 세션(hello·windows·snapshot·act·verify·cursor·shutdown).
 * - `platform`: `--platform`. 길이 접두 요청 하나를 받고 답 한 줄을 낸 뒤 끝난다.
 * - `paste-lease`: `--paste-lease`. 클립보드 임대. stdin을 열어 둔 채 진행한다.
 */
export type DesktopComputerUseMode = "session" | "platform" | "paste-lease";
export const DESKTOP_COMPUTER_USE_MODES: readonly DesktopComputerUseMode[] = ["session", "platform", "paste-lease"];

export type DesktopComputerUsePlatform = "darwin" | "win32" | "linux";

/** 창 주소만 보낸다. 창 제목·경로·세션 소유자는 포함하지 않는다. */
export interface DesktopComputerRecordTarget {
  readonly pid: number;
  readonly windowId: number;
  readonly processStartedAt: number;
}

/** Console → Desktop (SSE). `data`는 base64다. */
export type DesktopComputerUseCommand =
  | { readonly op: "record"; readonly request: string; readonly command: DesktopRecordCommand; readonly target?: DesktopComputerRecordTarget }
  | { readonly op: "ready"; readonly channel: string }
  | { readonly op: "spawn"; readonly process: string; readonly mode: DesktopComputerUseMode }
  | { readonly op: "stdin"; readonly process: string; readonly data: string }
  | { readonly op: "stdin-end"; readonly process: string }
  | { readonly op: "kill"; readonly process: string };

/**
 * 관리 Desktop이 연결 직후 알리는 자기 기기. 경로·토큰·사용자 이름은 싣지 않는다.
 * `helper.available`은 이 Desktop에 실행 가능한 헬퍼가 있는지, `platformVersion`은 그 헬퍼 ABI 판이다.
 */
export interface DesktopComputerUseHello {
  readonly relayVersion: number;
  readonly recording?: true;
  readonly platform: DesktopComputerUsePlatform;
  /** `os.release()` 같은 OS 판 문자열. 진단 표시용. */
  readonly osRelease: string;
  /** 관리 Desktop 기기의 정제된 표시 이름(브라우저 `hostLabel`과 같은 값). */
  readonly hostLabel: string | null;
  /** Desktop이 이 Console에 닿는 길 — 홈은 loopback, WSL은 wsl. */
  readonly accessPath: "loopback" | "wsl";
  readonly helper: { readonly available: boolean; readonly platformVersion: number | null };
}

/** Desktop → Console (relay). `data`는 base64다. 한 POST에 여러 건을 순서대로 싣는다. */
export type DesktopComputerUseEvent =
  | { readonly op: "record"; readonly request: string; readonly reply: DesktopRecordReply }
  | { readonly op: "record"; readonly request: string; readonly error: string }
  | { readonly op: "spawned"; readonly process: string }
  | { readonly op: "stdout"; readonly process: string; readonly data: string }
  /** 프로세스가 끝났다. `code`는 종료 코드, 신호로 끝났거나 모르면 null. 이 뒤에 그 프로세스 이벤트는 없다. */
  | { readonly op: "exit"; readonly process: string; readonly code: number | null }
  /** 띄우지 못했다. 이 뒤에 그 프로세스 이벤트는 없다. */
  | { readonly op: "error"; readonly process: string; readonly reason: "helper_missing" | "spawn_failed" | "unsupported_mode" | "too_many_processes" };

export type DesktopComputerUseRelayBody =
  | { readonly channel: string; readonly hello: DesktopComputerUseHello }
  | { readonly channel: string; readonly events: readonly DesktopComputerUseEvent[] };

/** Desktop 한 채널이 동시에 띄울 수 있는 헬퍼 수. 넘치면 `too_many_processes`로 답한다. */
export const DESKTOP_COMPUTER_USE_MAX_PROCESSES = 16;

function isId(value: unknown): value is string {
  return typeof value === "string" && DESKTOP_COMPUTER_USE_ID.test(value);
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/u;

export function isDesktopComputerUseCommand(value: unknown): value is DesktopComputerUseCommand {
  if (!isRecord(value)) return false;
  switch (value.op) {
    case "record": {
      if (!isId(value.request) || !isDesktopRecordCommand(value.command)) return false;
      const target = value.target;
      if (value.command.action !== "start") return target === undefined;
      return isRecord(target)
        && typeof target.pid === "number" && Number.isSafeInteger(target.pid) && target.pid > 0 && target.pid <= 0x7fffffff
        && typeof target.windowId === "number" && Number.isSafeInteger(target.windowId) && target.windowId > 0 && target.windowId <= 0xffffffff
        && typeof target.processStartedAt === "number" && Number.isFinite(target.processStartedAt) && target.processStartedAt > 0;
    }
    case "ready": return isId(value.channel);
    case "spawn": return isId(value.process) && (DESKTOP_COMPUTER_USE_MODES as readonly unknown[]).includes(value.mode);
    case "stdin": return isId(value.process) && typeof value.data === "string" && BASE64.test(value.data);
    case "stdin-end":
    case "kill": return isId(value.process);
    default: return false;
  }
}

export function isDesktopComputerUseHello(value: unknown): value is DesktopComputerUseHello {
  if (!isRecord(value) || !isRecord(value.helper)) return false;
  const { helper } = value;
  return Number.isSafeInteger(value.relayVersion) && (value.recording === undefined || value.recording === true)
    && (value.platform === "darwin" || value.platform === "win32" || value.platform === "linux")
    && typeof value.osRelease === "string" && value.osRelease.length <= 200
    && (value.hostLabel === null || (typeof value.hostLabel === "string" && value.hostLabel.length <= 200))
    && (value.accessPath === "loopback" || value.accessPath === "wsl")
    && typeof helper.available === "boolean"
    && (helper.platformVersion === null || Number.isSafeInteger(helper.platformVersion));
}

export function isDesktopComputerUseEvent(value: unknown): value is DesktopComputerUseEvent {
  if (!isRecord(value)) return false;
  if (value.op === "record") return isId(value.request) && ("reply" in value
    ? !("error" in value) && isDesktopRecordReply(value.reply)
    : typeof value.error === "string" && /^record_[a-z_]{1,80}$/u.test(value.error));
  if (!isId(value.process)) return false;
  switch (value.op) {
    case "spawned": return true;
    case "stdout": return typeof value.data === "string" && BASE64.test(value.data);
    case "exit": return value.code === null || Number.isSafeInteger(value.code);
    case "error": return value.reason === "helper_missing" || value.reason === "spawn_failed" || value.reason === "unsupported_mode" || value.reason === "too_many_processes";
    default: return false;
  }
}

export function isDesktopComputerUseRelayBody(value: unknown): value is DesktopComputerUseRelayBody {
  if (!isRecord(value) || !isId(value.channel)) return false;
  if ("hello" in value) return !("events" in value) && isDesktopComputerUseHello(value.hello);
  return Array.isArray(value.events) && value.events.every(isDesktopComputerUseEvent);
}
