import type { ShellUpdateStage } from "./shell-update.js";

/**
 * 네이티브 메뉴가 셸 갱신에 대해 할 수 있는 일. 창 안의 알림·버전 행과 같은 상태를 읽고 같은 명령을 보낸다 —
 * 두 자리가 서로 다른 사실을 말하지 않게 하기 위해 상태는 한 곳(셸 갱신기)에만 있다.
 */
export interface NativeUpdateActions {
  readonly enabled: () => boolean;
  readonly stage: () => ShellUpdateStage;
  readonly version: () => string | null;
  readonly check: () => void;
  readonly download: () => void;
  readonly restart: () => void;
}

export function createDisabledNativeUpdateActions(): NativeUpdateActions {
  return {
    enabled: () => false,
    stage: () => "idle",
    version: () => null,
    check: () => undefined,
    download: () => undefined,
    restart: () => undefined,
  };
}
