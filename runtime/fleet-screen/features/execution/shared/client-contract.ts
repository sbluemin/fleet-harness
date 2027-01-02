import type { ClientNavigateCapability } from "../../workbench/shared/navigation.js";
import type { ReactNode } from "react";
import type { LocalizedText } from "@fleet-console/i18n";
import type { ObjectiveRecord } from "@fleet-console/protocol/features/objectives/shared/records/types";
import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import type { ClientMobileObjectiveCapability } from "../../workbench/shared/mobile.js";
import type { ObjectiveActivity, ObjectiveLifecycle, ObjectiveRuntimeHydration, ObjectiveRuntimeState } from "@fleet-console/protocol/features/execution/shared/runtime-state";

export type { ObjectiveActivity, ObjectiveLifecycle, ObjectiveRuntimeHydration, ObjectiveRuntimeState };

export interface ClientObjectiveRecordsCapability {
  rename(objectiveId: string, title: string): Promise<ObjectiveRecord>;
  /** 그 Objective 으로 간다 — 활성으로 세우고, 접혀 있으면 펴고, 키보드 초점을 준다. */
  focus(objectiveId: string): void;
}


export interface ConsoleObjectiveSummary {
  readonly commodoreId: string;
  readonly id: string;
  readonly theaterId: string;
  readonly type: string;
  readonly title: string;
  readonly executionMode?: ExecutionMode;
  readonly activity: "idle" | "running" | "awaiting" | "background" | "ended";
  /** `{ nested: true }` 로 읽은 구성원만 — 이 Objective 을 대표하는 부모. */
  readonly parentObjectiveId?: string;
  /**
   * `{ nested: true }` 로 읽은 부모(구성원을 거느린 Objective)만 — 구성원의 대기·실행을 끌어올리기 전 자기 활동이다.
   * 부모 자신의 대기·실행을 구성원 것과 가를 때 쓴다(`ownActivity ?? activity`). `activity` 와 같은 규칙으로 센다.
   */
  readonly ownActivity?: "idle" | "running" | "awaiting" | "background" | "ended";
}


export interface ObjectiveKindDescriptor {
  readonly pluginId: string | null;
  readonly type: string;
  readonly title: LocalizedText;
  readonly render?: (context: ObjectiveRenderContext) => ReactNode;
  /** 대화 머리 줄 오른쪽에 서는 표식과 동작. 그릴 것이 없으면 null 이다. */
  readonly captionActions?: (context: ObjectiveRenderContext) => ReactNode;
}


export interface ObjectiveRenderContext {
  readonly objectiveId: string;
  readonly navigate: ClientNavigateCapability;
  readonly active: boolean;
  /**
   * Requests DOM keyboard focus for the current Objective's primary body.
   * This is not a layout position, active state, or persistent state: a changed value means a new focus request.
   * `undefined` denotes an older host and `0` denotes no request; consumers must only detect change, not compare order.
   * Plugins cannot increment this host-owned value themselves.
   */
  readonly keyboardFocusRequestId?: number;
  readonly objectiveRecord: ObjectiveRecord;
  readonly language?: "en" | "ko";
  /**
   * 호스트가 이 Objective에 대해 해소한 런타임 축. `null`은 권위 스냅샷 도착 전이거나 축이
   * degraded라는 뜻이며, live/dormant 추정값이 아니다 — 패널 본문이 자기 진행 상태를 별도로
   * 판단하지 않고 이 값 하나를 읽어야 사이드바와 본문이 갈라지지 않는다.
   */
  readonly runtimeState: ObjectiveRuntimeState | null;
  /**
   * Whether this body is on a surface the user can read. `undefined` is an older
   * host and must be treated as live. `false` is a parked or hidden
   * body: the plugin must not hold a dedicated HTTP stream for it.
   */
  readonly bodyLive?: boolean;
  /** 모바일 Objective 화면에서만 호스트가 건네는 창구 — ⋮ 메뉴와 확인 시트를 호스트 문법으로 연다. */
  readonly mobileObjective?: ClientMobileObjectiveCapability;
}
