import type { RemoteStreamTargetSession } from "../../../foundation/remote-stream/index.js";

/**
 * 화면의 주인과 지금 조작하는 참가자(actor). 주인은 목표(objectiveId — 공유 컨텍스트면 루트)이거나 사령관(commodoreId)이다.
 * `ownerKind` 가 없는 프레임은 목표 소유로 읽는다.
 * 목표가 사령관 소속이면 `commodoreId` 에 그 사령관이 실리고, 사령관이 없으면 null 이다.
 */
export type CaptureTarget = {
  id: string;
  ownerKind?: "objective" | "commodore";
  objectiveId: string | null;
  commodoreId?: string | null;
  actor: string | null;
  title: string;
  offscreen?: boolean;
  minimized?: boolean;
};

/** 공유 불가의 사람이 고칠 수 있는 원인(서버의 비민감 사유 코드). 없으면 일반 식별 실패다. */
export type CaptureFailure = "accessibility_permission_required" | "screen_recording_permission_required";

/**
 * 원격 full 화면이 공용 바이너리 WS 스트림(`@fleet-console/screen/remote-stream`)으로 받는 미리보기 상태.
 * 지연은 마지막 프레임을 두고 경과 시간만 알리고, 권한 거부/종료는 세션을 해제해 이전 화면을 바로 비운다.
 * `off`는 호스트 설정이 꺼졌음을 서버 상태로 확인했을 때만 참이다.
 */
export type RemoteFrame = {
  readonly session: RemoteStreamTargetSession | null;
  readonly hasFrame: boolean;
  readonly lastFrameAt: number | null;
  /** Mutable timestamp reader so steady canvas frames never trigger per-frame React state updates. */
  readonly getLastFrameAt?: () => number | null;
  readonly waitingSince: number;
  readonly off: boolean;
};

export type Capture = {
  target: CaptureTarget;
  stream: MediaStream | null;
  failed: boolean;
  retry?: () => void;
  failure?: CaptureFailure;
  remote?: RemoteFrame;
  localStillUrl?: string | null;
};
