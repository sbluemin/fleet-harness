import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { registerConnectionSwitchReset } from "../../../../core/client/src/runtime/store-classification.js";

import type { ClientNavigateCapability } from "../../shared/navigation.js";
import type { ObjectiveCluster } from "../../../objectives/shared/objective-clusters.js";

import type { ObjectiveRecord } from "../../../../core/client/src/integration/types.js";

export {
  registerConversationObjectiveTab,
  type ConversationObjectiveTab,
} from "../../../../core/client/src/chrome/rail/objective-tabs.js";

/**
 * 대화 중심 화면에 다른 기능이 끼워 넣는 자리.
 *
 * 1. 가운데 칸 본문 — `setConversationBodyRenderer`. 기본은 그 Objective 의 기존 본문(채팅·터미널)이다. 렌더러가
 *    `null` 을 돌려주면 기본 본문이 선다. 그룹 대화는 구성원을 가진 Objective 에서만 자기 화면을 돌려주면 된다.
 * 2. 오른쪽 패널 앞 묶음 — `registerConversationObjectiveTab`(core 레일). 탭은 레일 패널로 서서 독점 슬롯·단일 외곽 폭을 받는다.
 *    탭 본문은 `useConversationSubject()` 로 지금 가운데 칸의 Objective 을, `useConversationStandIn()` 으로 플러그인 대화가
 *    대신하는 아직 서지 않은 Objective 을 읽는다.
 * 3. 사이드바 행 미리보기 — `setConversationPreviewSource`. 원천이 없거나 값이 없으면 행은 상태 문구를 보인다.
 * 4. 대신하는 Objective 의 입력창 — `setConversationStandInComposer`. 플러그인 대화가 아직 서지 않은 Objective 을 대신하면
 *    그 대화의 문맥(`ConversationSurfaceContext.composer`)으로 건넨다.
 * 5. 머리 줄 도구 묶음의 꼬리 — `setConversationToolbarTail`. Objective 대화의 알림 종 바로 오른쪽에 선다. 「⋯」 넘침 측정이 걷는
 *    도구 목록 밖이라 종처럼 끝까지 남는다.
 *
 * 모두 호스트 번들 안의 소비자 몫이다. 플러그인 번들은 모듈 사본이 갈릴 수 있어 여기에 등록하지 않는다.
 */

// ── 가운데 칸의 주인 ───────────────────────────────────────────────────────

/** 가운데 칸에 지금 선 Objective. 비어 있으면 null. 셸이 정하고 탭·렌더러가 읽는다. */
let subject: ObjectiveRecord | null = null;
const subjectListeners = new Set<() => void>();

export function publishConversationSubject(next: ObjectiveRecord | null): void {
  if (subject === next) return;
  subject = next;
  for (const listener of subjectListeners) listener();
}

export function getConversationSubject(): ObjectiveRecord | null {
  return subject;
}

/** 가운데 칸의 주인이 바뀔 때 부른다 — 훅을 쓸 수 없는 모듈 수준 소비자(탭 등록 여부)용. */
export function subscribeConversationSubject(listener: () => void): () => void {
  subjectListeners.add(listener);
  return () => { subjectListeners.delete(listener); };
}

export function useConversationSubject(): ObjectiveRecord | null {
  return useSyncExternalStore(
    (listener) => { subjectListeners.add(listener); return () => { subjectListeners.delete(listener); }; },
    () => subject,
    () => null,
  );
}

// ── 가운데 칸이 대신하는 Objective ─────────────────────────────────────────

/**
 * 가운데 칸의 플러그인 대화가 대신하는, 아직 서지 않은 Objective 의 id(`ConversationSurfaceDescriptor.standInObjectiveId`).
 * 있으면 오른쪽 패널은 Objective 대화처럼 선다(글자 탭·「구성원」). Objective 대화나 다른 플러그인 대화가 서면 null 이다.
 */
let standIn: string | null = null;
const standInListeners = new Set<() => void>();

export function publishConversationStandIn(next: string | null): void {
  if (standIn === next) return;
  standIn = next;
  for (const listener of standInListeners) listener();
}

export function getConversationStandIn(): string | null {
  return standIn;
}

export function subscribeConversationStandIn(listener: () => void): () => void {
  standInListeners.add(listener);
  return () => { standInListeners.delete(listener); };
}

export function useConversationStandIn(): string | null {
  return useSyncExternalStore(subscribeConversationStandIn, () => standIn, () => null);
}

// ── 목표 묶음 ─────────────────────────────────────────────────────────────

/**
 * 셸이 읽은 목표 묶음 — 탭 본문이 아바타 얼굴의 검토 대기·사람 차례·임무 완료를 다른 표면과 같은 사실로 고르게 한다.
 * 탭은 묶음 훅(플러그인 레지스트리)을 직접 가져오지 않고 이 자리에서 읽는다.
 */
let clusters: readonly ObjectiveCluster[] = [];
const clusterListeners = new Set<() => void>();

export function publishConversationClusters(next: readonly ObjectiveCluster[]): void {
  if (clusters === next) return;
  clusters = next;
  for (const listener of clusterListeners) listener();
}

export function useConversationClusters(): readonly ObjectiveCluster[] {
  return useSyncExternalStore(
    (listener) => { clusterListeners.add(listener); return () => { clusterListeners.delete(listener); }; },
    () => clusters,
    () => clusters,
  );
}

// 활성 서버 전환 시 현재 화면 거울 3종만 동기 초기화한다(호스트 기능 등록 5종은 문서 수명으로 유지).
// 초기화 도중 구독자를 동기 발화하면 아직 초기화되지 않은 다른 스토어(예: objectives-state)가
// 옛 서버 id로 서버 조회를 쏘므로, 여기서는 값만 비우고 리스너는 부르지 않는다.
registerConnectionSwitchReset("workspace:conversation-slots", () => {
  subject = null;
  standIn = null;
  clusters = [];
});

// ── 가운데 칸 본문 ─────────────────────────────────────────────────────────

export interface ConversationBodyContext {
  /** 가운데 칸의 주인 — 구성원을 가진 목표면 지휘관이다. */
  readonly objectiveRecord: ObjectiveRecord;
  /** 지금 본문을 보이는 Objective — 오른쪽 「구성원」 탭에서 구성원을 고르면 그 구성원, 아니면 주인. */
  readonly bodyObjective: ObjectiveRecord;
  /** 주인의 구성원(코어의 부모 관계). 없으면 빈 배열. */
  readonly nestedObjectiveRecords: readonly ObjectiveRecord[];
  readonly language: "en" | "ko";
  /** 셸이 그릴 기본 본문 — 렌더러가 감싸 쓰거나 무시한다. 같은 렌더에서 두 번 그리지 않는다. */
  readonly defaultBody: ReactNode;
  /**
   * 이 참여자의 기존 본문 슬롯을 그린다. 데스크톱 원장 분할 화면이 칸마다 부른다.
   * 셸(`ConversationColumn`)이 구현한다. 같은 objectiveId 의 슬롯은 한 번에 하나만 트리에 둔다 —
   * `defaultBody` 와 같은 id 를 같이 세우면 본문 풀이 한쪽만 붙인다. 폰 경로는 이 포트를 쓰지 않는다.
   */
  readonly renderParticipantBody: (objectiveRecord: ObjectiveRecord) => ReactNode;
  /** 기본 본문 대신 세운 글의 파일 링크 열기 — 기본 본문(Objective 본문)이 받는 것과 같은 창구. */
  readonly navigate: ClientNavigateCapability;
  /** 이 대화의 Objective 브라우저 칸을 연다(여는 일만) — 기본 본문의 링크 카드 「Objective 브라우저」 행과 같은 자리. 본문 Objective 이 브라우저를 내주지 않으면 없다. */
  readonly openObjectiveBrowser?: () => void;
}

export type ConversationBodyRenderer = (context: ConversationBodyContext) => ReactNode | null;

let bodyRenderer: ConversationBodyRenderer | null = null;
const bodyListeners = new Set<() => void>();

/** 가운데 칸 본문 렌더러를 둔다. 하나만 선다 — 나중 등록이 이긴다. 돌려준 함수로 걷는다. */
export function setConversationBodyRenderer(renderer: ConversationBodyRenderer): () => void {
  bodyRenderer = renderer;
  for (const listener of bodyListeners) listener();
  return () => {
    if (bodyRenderer !== renderer) return;
    bodyRenderer = null;
    for (const listener of bodyListeners) listener();
  };
}

export function useConversationBodyRenderer(): ConversationBodyRenderer | null {
  return useSyncExternalStore(
    (listener) => { bodyListeners.add(listener); return () => { bodyListeners.delete(listener); }; },
    () => bodyRenderer,
    () => null,
  );
}

// ── 머리 줄 도구 묶음의 꼬리 ───────────────────────────────────────────────

export interface ConversationToolbarTailContext {
  /** 가운데 칸의 주인 — 구성원을 가진 목표면 지휘관이다. */
  readonly objectiveRecord: ObjectiveRecord;
  /** 주인의 구성원(코어의 부모 관계). 없으면 빈 배열. */
  readonly nestedObjectiveRecords: readonly ObjectiveRecord[];
  readonly language: "en" | "ko";
}

/** 머리 줄 도구 묶음에서 알림 종 바로 오른쪽에 붙는 자리 — 그룹 대화의 화면 전환처럼 이 대화에만 서는 단추. `null` 이면 비운다. */
export type ConversationToolbarTailRenderer = (context: ConversationToolbarTailContext) => ReactNode | null;

let toolbarTail: ConversationToolbarTailRenderer | null = null;
const toolbarTailListeners = new Set<() => void>();

/** 머리 줄 꼬리 렌더러를 둔다. 하나만 선다 — 나중 등록이 이긴다. 돌려준 함수로 걷는다. */
export function setConversationToolbarTail(renderer: ConversationToolbarTailRenderer): () => void {
  toolbarTail = renderer;
  for (const listener of toolbarTailListeners) listener();
  return () => {
    if (toolbarTail !== renderer) return;
    toolbarTail = null;
    for (const listener of toolbarTailListeners) listener();
  };
}

export function useConversationToolbarTail(): ConversationToolbarTailRenderer | null {
  return useSyncExternalStore(
    (listener) => { toolbarTailListeners.add(listener); return () => { toolbarTailListeners.delete(listener); }; },
    () => toolbarTail,
    () => null,
  );
}

// ── 대신하는 Objective 의 입력창 ──────────────────────────────────────────

/** 플러그인 대화가 대신하는 Objective(시작 전·완료한 목표)의 입력창 렌더러 — 그 id 의 묶음 대화 계약으로 그린다. */
export type ConversationStandInComposerRenderer = (objectiveId: string, language: "en" | "ko") => ReactNode;

let standInComposer: ConversationStandInComposerRenderer | null = null;
const standInComposerListeners = new Set<() => void>();

/** 대신하는 Objective 의 입력창 렌더러를 둔다. 하나만 선다 — 나중 등록이 이긴다. 돌려준 함수로 걷는다. */
export function setConversationStandInComposer(renderer: ConversationStandInComposerRenderer): () => void {
  standInComposer = renderer;
  for (const listener of standInComposerListeners) listener();
  return () => {
    if (standInComposer !== renderer) return;
    standInComposer = null;
    for (const listener of standInComposerListeners) listener();
  };
}

export function useConversationStandInComposer(): ConversationStandInComposerRenderer | null {
  return useSyncExternalStore(
    (listener) => { standInComposerListeners.add(listener); return () => { standInComposerListeners.delete(listener); }; },
    () => standInComposer,
    () => null,
  );
}

// ── Objective 이름 변경 ────────────────────────────────────────────────────

type ConversationObjectiveRename = (objectiveId: string, title: string) => void;

let objectiveRecordRename: ConversationObjectiveRename | null = null;
const objectiveRecordRenameListeners = new Set<() => void>();

/** 오른쪽 패널 머리의 이름 편집이 확정할 길 — Objective 목록을 가진 쪽이 사이드바 칩과 같은 이름 변경 핸들러를 둔다. 돌려준 함수로 걷는다. */
export function setConversationObjectiveRename(rename: ConversationObjectiveRename): () => void {
  objectiveRecordRename = rename;
  for (const listener of objectiveRecordRenameListeners) listener();
  return () => {
    if (objectiveRecordRename !== rename) return;
    objectiveRecordRename = null;
    for (const listener of objectiveRecordRenameListeners) listener();
  };
}

export function useConversationObjectiveRename(): ConversationObjectiveRename | null {
  return useSyncExternalStore(
    (listener) => { objectiveRecordRenameListeners.add(listener); return () => { objectiveRecordRenameListeners.delete(listener); }; },
    () => objectiveRecordRename,
    () => null,
  );
}

// ── 사이드바 행 미리보기 ───────────────────────────────────────────────────

export interface ConversationRowPreview {
  readonly text: string;
}

export interface ConversationPreviewSource {
  readonly subscribe: (listener: () => void) => () => void;
  /** 행 id 로 미리보기를 찾는다. 같은 값이면 같은 참조를 돌려줘야 한다(useSyncExternalStore). */
  readonly get: (objectiveId: string) => ConversationRowPreview | null;
}

let previewSource: ConversationPreviewSource | null = null;
const previewSourceListeners = new Set<() => void>();
const NO_PREVIEW_SOURCE: ConversationPreviewSource = { subscribe: () => () => undefined, get: () => null };

/** 미리보기 원천을 둔다(그룹 타임라인 계약이 들어오면 그쪽이 부른다). 돌려준 함수로 걷는다. */
export function setConversationPreviewSource(source: ConversationPreviewSource): () => void {
  previewSource = source;
  for (const listener of previewSourceListeners) listener();
  return () => {
    if (previewSource !== source) return;
    previewSource = null;
    for (const listener of previewSourceListeners) listener();
  };
}

/** 행 하나의 미리보기 — 원천이 없으면 늘 null 이다. 행은 그때 상태 문구를 보인다. */
export function useConversationRowPreview(objectiveId: string): ConversationRowPreview | null {
  const source = useSyncExternalStore(
    (listener) => { previewSourceListeners.add(listener); return () => { previewSourceListeners.delete(listener); }; },
    () => previewSource ?? NO_PREVIEW_SOURCE,
    () => NO_PREVIEW_SOURCE,
  );
  return useSyncExternalStore(source.subscribe, () => source.get(objectiveId), () => null);
}
