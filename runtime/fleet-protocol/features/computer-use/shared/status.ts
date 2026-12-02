export const COMPUTER_USE_PERMISSIONS = ["accessibility", "screenRecording"] as const;
/** 설정 화면의 "권한 요청": 빠진 권한을 macOS 요청 창으로 묻고, 간격 안에 다시 누르면 시스템 설정을 연다. */
export const COMPUTER_USE_PERMISSION_REQUEST_PATH = "/api/v1/computer-use/permission-request";
export type ComputerUseOs = "darwin" | "win32";
export type ComputerUsePermission = (typeof COMPUTER_USE_PERMISSIONS)[number];
/**
 * 헬퍼를 띄우는 관리 Desktop과의 연결. 브라우저의 executionHost 판정과 같다.
 * - `unmanaged`: 어느 Desktop도 이 Console을 관리하지 않는다. 쓸 수 없다.
 * - `manager_disconnected`: 관리 Desktop의 컴퓨터 사용 채널이 끊겼거나 아직 붙지 않았다.
 * - `desktop_outdated`: 관리 Desktop은 붙어 있지만(브라우저 채널) 컴퓨터 사용 중계를 모르는 옛 판이다.
 */
export type ComputerUseHostStatus = "connected" | "manager_disconnected" | "desktop_outdated" | "unmanaged";
export interface ComputerUseSettingsStatus {
  readonly enabled: boolean;
  readonly supported: boolean;
  readonly helperAvailable: boolean;
  readonly missingPermissions: readonly ComputerUsePermission[] | null;
  /** TCC가 권한을 판정하는 앱의 표시 이름(Fleet Console, Fleet Console Dev, 터미널 등). 읽지 못하면 null. */
  readonly permissionHolder: string | null;
  readonly selfCheckFailed: boolean;
  /** 헬퍼가 도는 호스트 OS. 문구 선택과 권한 행 표시에만 쓴다. 없으면 macOS로 읽는다(옛 호스트). */
  readonly os?: ComputerUseOs;
  /** 관리 Desktop과의 연결. 없으면 옛 호스트(헬퍼를 Console이 직접 띄우던 판)다. */
  readonly host?: ComputerUseHostStatus;
}
