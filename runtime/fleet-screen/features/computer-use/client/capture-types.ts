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
 * 원격 full 화면이 받는 정지 화면(결정 8cd1a62d). `url`은 마지막으로 받아 아직 가리지 않은 이미지다.
 * 지연은 마지막 이미지를 두고 경과 시간만 알리고, 거부(403 등)는 이전 이미지를 바로 가린다. `off`는 호스트 설정이 꺼졌음을
 * 서버 상태로 확인했을 때만 참이다 — 거부만으로 꺼졌다고 단정하지 않는다.
 */
export type RemoteFrame = {
  readonly url: string | null;
  readonly lastFrameAt: number | null;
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
