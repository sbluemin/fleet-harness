/**
 * 클라이언트 모듈 수준 스토어 3분류 표 (`design.md` 1.5절).
 *
 * 모든 모듈 수준 클라이언트 스토어·상태 파일은 아래 셋 중 정확히 하나에 속한다:
 * - `"per-server"` (`(가)`): `ServerStore.retain(retainKey, ...)`로 서버별 독립 인스턴스 보유.
 * - `"device"` (`(나)`): 기기 설정·창 배치·일시 크롬·런타임 컨테이너 등 서버와 무관한 단일 상태.
 * - `"reset-on-switch"` (`(다)`): 아직 서버별로 가르지 않은 기능 스토어. 활성 서버 전환 시
 *   `resetUnmigratedStoresForConnectionSwitch()`가 동기적으로 비운다(이전 서버 자료 노출 금지).
 *
 * 강제 시험(`tests/store-classification.test.ts`)이 `core/client/src`와 `features/*\/client`의
 * 모든 스토어·상태 모듈이 이 표에 빠짐없이 등록됐는지, 빠지거나 낡은 경로가 없는지 검사한다.
 */

export type ClientStoreCategory = "per-server" | "device" | "reset-on-switch";
export type ClientStoreOwner = "skeleton" | "feature-a" | "feature-b";

export interface ClientStoreClassificationEntry {
  /** `runtime/fleet-screen/` 기준 상대 경로. */
  readonly path: string;
  readonly category: ClientStoreCategory;
  readonly owner: ClientStoreOwner;
  /** `category === "per-server"`일 때 `ServerStore.retain(...)` 키. */
  readonly retainKey?: string;
  readonly note?: string;
}

/**
 * 파일명·`createListenerSet` 규칙에는 걸리지만 모듈 상태 스토어가 아닌 순수 유틸리티/훅/테스트 가짜 파일.
 * 새 파일을 여기에 넣을 때는 왜 스토어가 아닌지 근거를 남긴다.
 */
export const NON_STORE_UTILITY_MODULES: Readonly<Record<string, string>> = {
  "core/client/src/hooks/use-store.ts": "integration/store.ts 위의 얇은 React 선택 훅",
  "core/client/src/integration/http-capabilities.ts": "호스트 능력 어댑터 팩토리(모듈 상태 없음)",
  "core/client/src/integration/listener-set.ts": "구독자 집합 유틸리티",
  "core/client/src/app/window-state.ts": "마운트가 소유하는 창 배치와 대상의 팩토리(모듈 상태 없음)",
  "core/client/src/app/companion-chat-target.ts": "제독 대화창 대상 스토어 팩토리(인스턴스는 별도 창과 콘솔 호스트가 소유)",
  "core/client/src/runtime/fake-slots.ts": "단위 시험용 가짜 자리 팩토리",
  "core/client/src/runtime/conversation-resume.ts": "ServerStore가 소유하는 탭별 대화 복원 팩토리(모듈 상태 없음)",
  "core/client/src/runtime/server-bucket.ts": "활성 서버와 서버별 버킷의 접근자(서버 자료 없음, 머신 목록 변화만 전달)",
  "core/client/src/runtime/request-gate.ts": "ServerStoreRegistry가 소유하는 HTTP 요청 문 인스턴스 팩토리",
  "features/commodore/client/commodore-map/webgl/map-webgl-renderer.ts": "지도 WebGL 렌더러 클래스(모듈 전역 스토어 아님)",
  "features/execution/client/agent/chat/chat-store.ts": "모듈 가변 상태 없는 채팅 소켓 훅·세션 팩토리",
  "features/execution/client/composer-primitives/attachment-store.ts": "모듈 가변 상태 없는 첨부 상태 팩토리(인스턴스는 서버별 초안 스토어 소유)",
  "features/objectives/client/member-run-state.ts": "목표와 구성원의 현재 활동을 받아 표시 상태만 계산하는 순수 함수",
  "features/the-world/client/village-aura-state.ts": "마을 작업 상태 오라 순수 팔레트·분류 유틸리티(모듈 가변 상태 없음)",
  "features/commodore/client/taskforce/room-members.ts": "머신마다의 목록을 읽어 방의 성원을 모으는 훅(값은 각 서버의 상점이 보유하고, 여기에는 구독자 집합만 있음)",
  "features/workspace/client/command-board/command-board-fleet.ts": "머신마다의 상점을 읽어 모으는 훅(값은 각 서버의 상점이 보유하고, 여기에는 바뀌지 않은 결과의 재사용만 있음)",
  "features/updates/client/release-state.ts": "릴리스 노트 키 순수 계산 함수(상태는 core:console-state 보유)",
};

export const CLIENT_STORE_CLASSIFICATION: readonly ClientStoreClassificationEntry[] = [
  // ── (가) 코어 서버 범위 — 뼈대 개발 소유 (ServerStore.retain 분리 완료) ───────────────
  { path: "core/client/src/integration/store.ts", category: "per-server", owner: "skeleton", retainKey: "core:console-state" },
  { path: "core/client/src/runtime/server-presence.ts", category: "per-server", owner: "skeleton", retainKey: "presence:v1" },
  { path: "core/client/src/integration/objective-records-sse.ts", category: "per-server", owner: "skeleton", retainKey: "core:sse" },
  { path: "core/client/src/integration/boot-schedule.ts", category: "per-server", owner: "skeleton", retainKey: "core:boot" },
  { path: "core/client/src/runtime/server-boot.ts", category: "per-server", owner: "skeleton", retainKey: "core:boot" },
  { path: "core/client/src/integration/objective-archive.ts", category: "per-server", owner: "skeleton", retainKey: "core:archive" },
  { path: "core/client/src/integration/backend-api-catalog.ts", category: "per-server", owner: "skeleton", retainKey: "core:api-catalog" },
  { path: "core/client/src/chrome/rail/rail-store.ts", category: "per-server", owner: "skeleton", retainKey: "core:rail" },
  { path: "core/client/src/chrome/mobile/mobile-store.ts", category: "per-server", owner: "skeleton", retainKey: "core:mobile-nav" },
  { path: "core/client/src/chrome/pane/pane-store.ts", category: "per-server", owner: "skeleton", retainKey: "core:pane" },
  { path: "core/client/src/chrome/expanded-surface/store.ts", category: "per-server", owner: "skeleton", retainKey: "core:expanded-surface" },
  { path: "core/client/src/app/flow-world-return.ts", category: "per-server", owner: "skeleton", retainKey: "flow:world-return", note: "플로우를 닫으면 돌아갈 월드" },
  { path: "core/client/src/integration/palette-recent.ts", category: "per-server", owner: "skeleton", retainKey: "core:palette-recent" },
  { path: "core/client/src/runtime/scroll-memory.ts", category: "per-server", owner: "skeleton", retainKey: "core:scroll-memory" },
  { path: "core/client/src/runtime/server-attention.ts", category: "per-server", owner: "skeleton", retainKey: "core:attention" },
  { path: "core/client/src/runtime/server-route.ts", category: "per-server", owner: "skeleton", retainKey: "core:route" },
  { path: "core/client/src/integration/console-version.ts", category: "per-server", owner: "skeleton", retainKey: "core:served-version" },
  { path: "core/client/src/integration/world-bridge.tsx", category: "per-server", owner: "skeleton", retainKey: "core:world-metrics" },
  { path: "features/remote-access/client/remote-hosts.ts", category: "per-server", owner: "skeleton", retainKey: "remote-access:hosts" },

  // ── (가) 기능 서버 범위 — 이미 ServerStore.retain 분리 완료 ───────────────────────────
  { path: "features/browser/client/browser-surface.ts", category: "per-server", owner: "feature-b", retainKey: "browser-surface" },
  { path: "features/commodore/client/commodore-inbox-section.tsx", category: "per-server", owner: "feature-b", retainKey: "commodore:drafts" },
  { path: "features/workbench/client/sidebar/sidebar-state.ts", category: "per-server", owner: "feature-b", retainKey: "workbench:sidebar" },
  { path: "features/commodore/client/commodore-list.ts", category: "per-server", owner: "feature-b", retainKey: "commodore:list" },
  { path: "features/commodore/client/commodore-person-inbox.tsx", category: "per-server", owner: "feature-b", retainKey: "commodore:decision-return" },
  { path: "features/commodore/client/commodore-plugins.tsx", category: "per-server", owner: "feature-b", retainKey: "commodore:plugins-catalog" },
  { path: "features/commodore/client/commodore-state.ts", category: "per-server", owner: "feature-b", retainKey: "commodore:state" },
  { path: "features/commodore/client/taskforce/state.ts", category: "per-server", owner: "feature-b", retainKey: "commodore:taskforces" },
  { path: "features/commodore/client/taskforce/taskforce.tsx", category: "per-server", owner: "feature-b", retainKey: "commodore:taskforce-image-payloads" },
  { path: "features/settings/client/execution-settings.ts", category: "per-server", owner: "feature-b", retainKey: "settings:execution" },
  { path: "features/settings/client/global-settings-store.ts", category: "per-server", owner: "feature-b", retainKey: "settings:global" },
  { path: "features/the-world/client/world-store.ts", category: "per-server", owner: "feature-b", retainKey: "the-world:state" },
  { path: "features/updates/client/update-progress-store.ts", category: "per-server", owner: "feature-b", retainKey: "updates" },
  { path: "features/models/client/model-auth.ts", category: "per-server", owner: "feature-a", retainKey: "models:model-auth" },
  { path: "features/models/client/cli-runtimes-store.ts", category: "per-server", owner: "feature-a", retainKey: "models:cli-runtimes" },
  { path: "features/execution/client/composer-primitives/message-delivery.ts", category: "per-server", owner: "feature-a", retainKey: "composer:delivery" },
  { path: "features/execution/client/agent/chat/composer-inbox.ts", category: "per-server", owner: "feature-a", retainKey: "execution:composer-inbox" },
  { path: "features/execution/client/agent/chat/group/group-composer.tsx", category: "per-server", owner: "feature-a", retainKey: "execution:group-drafts" },
  { path: "features/execution/client/agent/connection.ts", category: "per-server", owner: "feature-a", retainKey: "execution:agent-connection" },
  { path: "features/execution/client/agent/index.tsx", category: "per-server", owner: "feature-a", retainKey: "execution:launch-attachment-origins" },
  { path: "features/execution/client/agent/store.ts", category: "per-server", owner: "feature-a", retainKey: "execution:agent" },
  { path: "features/execution/client/approval/store.ts", category: "per-server", owner: "feature-a", retainKey: "execution:approvals" },
  { path: "features/execution/client/objective-marks.ts", category: "per-server", owner: "feature-a", retainKey: "execution:marks" },
  { path: "features/execution/client/objective-view-state.ts", category: "per-server", owner: "feature-a", retainKey: "execution:view-state" },
  { path: "features/objectives/client/followups.ts", category: "per-server", owner: "feature-a", retainKey: "objectives:followups" },
  { path: "features/objectives/client/handed-actions.tsx", category: "per-server", owner: "feature-a", retainKey: "objectives:return-drafts" },
  { path: "features/objectives/client/objectives-state.ts", category: "per-server", owner: "feature-a", retainKey: "objectives:state" },
  { path: "features/workspace/client/command-board/command-board-store.ts", category: "per-server", owner: "feature-a", retainKey: "workspace:command-board", note: "2층 분리: open·selectedCommodores는 서버별, viewMode는 storage.device" },
  { path: "features/workspace/client/command-board/command-board-detail-fold.ts", category: "per-server", owner: "feature-a", retainKey: "workspace:objective-detail-fold", note: "목표 상세 접힘 덮어쓰기만 server.storage boundedMap(fleet-console.objective-detail.fold)에 저장" },
  { path: "features/workspace/client/conversation/context-rail/store.ts", category: "per-server", owner: "feature-a", retainKey: "workspace:context-rail" },
  { path: "features/workspace/client/conversation/conversation-composer-focus.ts", category: "per-server", owner: "feature-a", retainKey: "workspace:composer-focus" },
  { path: "features/workspace/client/conversation/conversation-surface-store.ts", category: "per-server", owner: "feature-a", retainKey: "workspace:conversation-surface" },
  { path: "features/workspace/client/conversation/workbench/workbench-store.ts", category: "per-server", owner: "feature-a", retainKey: "workspace:workbench" },
  { path: "features/workspace/client/sidebar/commander-expansion.ts", category: "per-server", owner: "feature-a", retainKey: "workspace:commander-expansion" },
  { path: "features/workspace/client/sidebar/objective-records-side-bar-store.ts", category: "per-server", owner: "feature-a", retainKey: "workspace:sidebar-activity", note: "2층 분리: 폭·수동 접힘은 storage.device, 활동 전이 기준선은 workspace:sidebar-activity" },
  { path: "features/workspace/client/theater-inbox/store.ts", category: "per-server", owner: "feature-a", retainKey: "workspace:theater-inbox" },

  // ── (나) 기기 범위 · 창/크롬/런타임 컨테이너 — 서버 전환과 무관하게 단일 유지 ───────────
  { path: "core/client/src/runtime/companion-entry-guide.ts", category: "device", owner: "skeleton", note: "데스크톱 컴패니언 최초 진입·복귀 1회 안내 확인 상태(storage.device)" },
  { path: "core/client/src/runtime/screen-runtime.ts", category: "device", owner: "skeleton", note: "mountScreen 소유 호스트 포트(ScreenSlots·ScreenStorage) 정식 접근자" },
  { path: "core/client/src/runtime/server-navigation.ts", category: "device", owner: "skeleton", note: "다중 서버 도착 이동·서버 추가 모달 일시 UI 상태" },
  { path: "core/client/src/runtime/server-store.ts", category: "device", owner: "skeleton", note: "ServerStoreRegistry (모든 서버 인스턴스의 컨테이너)" },
  { path: "core/client/src/runtime/layout-policy.ts", category: "device", owner: "skeleton", note: "slots.shell.layout 반응형 배치 정책" },
  { path: "core/client/src/integration/desktop-shell.ts", category: "device", owner: "skeleton", note: "slots.shell.appVersion·window 어댑터" },
  { path: "core/client/src/integration/desktop-shell-update.ts", category: "device", owner: "skeleton", note: "slots.updates 앱 업데이트 상태" },
  { path: "core/client/src/integration/view-mode-store.ts", category: "device", owner: "skeleton", note: "wide/mobile 배치 모드" },
  { path: "core/client/src/integration/mobile-appearance-store.ts", category: "device", owner: "skeleton", note: "모바일 색상·글자 배율·안전 영역" },
  { path: "core/client/src/integration/shortcut-bindings.ts", category: "device", owner: "skeleton", note: "기기 단축키 등록부" },
  { path: "core/client/src/chrome/mobile/mobile-choice-store.ts", category: "device", owner: "skeleton", note: "일시적 설정 선택 팝업(전환 시 닫음)" },
  { path: "core/client/src/chrome/mobile/mobile-motion.ts", category: "device", owner: "skeleton", note: "일시적 좌측 드로어 가장자리 드래그 추종 상태(기기 화면 제스처)" },
  { path: "core/client/src/chrome/mobile/mobile-subscreen-store.ts", category: "device", owner: "skeleton", note: "일시적 설정 하위 화면 스택(전환 시 비움)" },
  { path: "core/client/src/chrome/pane/pane-width-store.ts", category: "device", owner: "skeleton", note: "기기 창 기준 페인 폭(storage.device)" },
  { path: "core/client/src/chrome/rail/objective-tabs.ts", category: "device", owner: "skeleton", note: "현재 마운트된 대화 화면의 레일 탭 등록부" },
  { path: "core/client/src/chrome/media-viewer/unified-media-viewer-store.ts", category: "device", owner: "skeleton", note: "일시적 공용 전체 확대 뷰어 상태(전환 시 닫음)" },
  { path: "core/client/src/i18n/index.ts", category: "device", owner: "skeleton", note: "기기 언어(storage.device)" },
  { path: "features/objectives/client/commodore-host.ts", category: "device", owner: "feature-a", note: "화면이 설치한 사령관 호스트 어댑터와 구독" },
  { path: "features/objectives/client/local-date.ts", category: "device", owner: "feature-a", note: "기기 로컬 달력 날짜(YYYY-MM-DD) 자정·창 복귀 구독" },
  { path: "features/objectives/client/unified-detail-nav.ts", category: "device", owner: "feature-a", note: "사령관 공용 목표 상세 패널 열기 브리지 핸들러 등록" },
  { path: "features/settings/client/device-fonts.ts", category: "device", owner: "feature-b", note: "기기 설치 글꼴 캐시" },
  { path: "features/settings/client/settings-door.ts", category: "device", owner: "feature-b", note: "일시적 설정 모달 열림 상태(전환 시 닫음)" },
  { path: "features/settings/client/taskforce-highlight.ts", category: "device", owner: "feature-b", note: "일시적 설정 행 강조 신호" },
  { path: "features/workspace/client/conversation/arena-insets.ts", category: "device", owner: "feature-a", note: "현재 창의 레이아웃 인셋 측정치" },
  { path: "features/models/client/models-page-nav.ts", category: "device", owner: "feature-a", note: "모델 페이지가 열 탭(라우팅 풀·공급자 연결·CLI 런타임) 요청 — 일시적 화면 이동 상태" },
  { path: "features/workspace/client/conversation/stage-view-store.ts", category: "device", owner: "feature-a", note: "일시적 독립 본문 스테이지 전환 상태(서버·대화 전환 시 닫음)" },
  { path: "features/workspace/client/sidebar/commander-row-menu-store.ts", category: "device", owner: "feature-a", note: "일시적 사이드바 행 팝오버 메뉴(전환 시 닫음)" },

  // ── (다) 미분리 기능 스토어 — 전환 시 동기 초기화 대상 (기능 A 소유, M3·M4 이관 예정) ──
  { path: "features/models/client/model-roster-store.ts", category: "reset-on-switch", owner: "feature-a", note: "registerConnectionSwitchReset('models:model-roster') 등록" },
  { path: "features/execution/client/agent/chat/group-timeline-store.ts", category: "reset-on-switch", owner: "feature-a", note: "registerConnectionSwitchReset('execution:group-timeline') 등록" },
  { path: "features/execution/client/agent/experiments-api.ts", category: "reset-on-switch", owner: "feature-a", note: "registerConnectionSwitchReset('execution:objective-reveals') 등록" },
  { path: "features/objectives/client/shared-folder-count.ts", category: "reset-on-switch", owner: "feature-a", note: "registerConnectionSwitchReset('objectives:shared-folder-count') 등록" },
  { path: "features/quota/client/cli-auth.ts", category: "reset-on-switch", owner: "feature-a", note: "registerConnectionSwitchReset('quota:cli-auth') 등록" },
  { path: "features/quota/client/provider-login.ts", category: "reset-on-switch", owner: "feature-a", note: "registerConnectionSwitchReset('quota:provider-login') 등록" },
  { path: "features/quota/client/summary-store.ts", category: "reset-on-switch", owner: "feature-a", note: "registerConnectionSwitchReset('quota:summary') 등록" },
  { path: "features/quota/client/toolbar-setting.ts", category: "reset-on-switch", owner: "feature-a", note: "registerConnectionSwitchReset('quota:toolbar-setting') 등록" },
  { path: "features/workspace/client/avatar-events.ts", category: "reset-on-switch", owner: "feature-a", note: "registerConnectionSwitchReset('workspace:avatar-book') 등록" },
  { path: "features/workspace/client/conversation/conversation-slots.ts", category: "reset-on-switch", owner: "feature-a", note: "registerConnectionSwitchReset('workspace:conversation-slots') 등록(거울 3종만 초기화)" },
  { path: "features/workspace/client/sidebar/unified-sidebar.ts", category: "per-server", owner: "feature-a", retainKey: "workspace:unified-sidebar", note: "homeStore.retain('workspace:unified-sidebar') 다중 서버 통합 배치 컨트롤러" },

  // ── (다) 미분리 기능 스토어 — 전환 시 동기 초기화 대상 (기능 B 소유, M3·M4 이관 예정) ──
  { path: "features/admiral/client/admiral-decision-dock.tsx", category: "per-server", owner: "feature-b", retainKey: "admiral:ask-drafts", note: "제독 질문에 아직 보내지 않은 답" },
  { path: "features/commodore/client/commodore-reads.ts", category: "per-server", owner: "feature-b", retainKey: "commodore:reply-reads", note: "대화창끼리 공유하는 사령관 답변 읽음 위치" },
  { path: "features/admiral/client/admiral-draft.ts", category: "per-server", owner: "feature-b", retainKey: "admiral:draft", note: "제독 입력창에 쓰던 글·참조·첨부" },
  { path: "features/admiral/client/admiral-state.ts", category: "reset-on-switch", owner: "feature-b", note: "registerConnectionSwitchReset('admiral:state') 등록" },
  { path: "features/browser/client/browser-engine.ts", category: "reset-on-switch", owner: "feature-b", note: "registerConnectionSwitchReset('browser:engine') 등록" },
  { path: "features/browser/client/fleet-chrome-card.tsx", category: "reset-on-switch", owner: "feature-b", note: "registerConnectionSwitchReset('browser:fleet-chrome') 등록" },
  { path: "features/browser/client/suggestion-settings.ts", category: "reset-on-switch", owner: "feature-b", note: "registerConnectionSwitchReset('browser:suggestion-settings') 등록" },
  { path: "features/commodore/client/commodore-conversation-nav.ts", category: "reset-on-switch", owner: "feature-b", note: "registerConnectionSwitchReset('commodore:conversation-nav') 등록(일시 턴 드러내기·설정 팝오버 요청)" },
  { path: "features/commodore/client/commodore-map/map-mode.ts", category: "reset-on-switch", owner: "feature-b", note: "registerConnectionSwitchReset('commodore:map-mode') 등록" },
  { path: "features/commodore/client/commodore-objective-panel-store.ts", category: "reset-on-switch", owner: "feature-b", note: "registerConnectionSwitchReset('commodore:objective-panel') 등록(사령관 목표 패널 열림·펼침·읽음 상태)" },
  { path: "features/commodore/client/taskforce/taskforce-activity-panel-store.ts", category: "reset-on-switch", owner: "feature-b", note: "registerConnectionSwitchReset('commodore:taskforce-activity-panel') 등록(태스크포스 활동 패널 열림·펼침·검색 상태)" },
  { path: "features/commodore/client/global-plugins.ts", category: "reset-on-switch", owner: "feature-b", note: "registerConnectionSwitchReset('commodore:global-plugins') 등록" },
  { path: "features/onboarding/client/seen-store.ts", category: "reset-on-switch", owner: "feature-b", note: "registerConnectionSwitchReset('onboarding:seen') 등록(재시도 취소)" },
];

export type ConnectionSwitchResetFn = () => void;

const switchResetRegistry = new Map<string, ConnectionSwitchResetFn>();

/**
 * 아직 `(다)`(미분리) 상태인 기능 스토어가 활성 서버 전환 시 동기 초기화를 등록하는 창구.
 * 해당 스토어가 `(가)`(`ServerStore.retain`)로 이관되면 등록을 지우고 표의 `category`를 `"per-server"`로 옮긴다.
 */
export function registerConnectionSwitchReset(key: string, reset: ConnectionSwitchResetFn): () => void {
  switchResetRegistry.set(key, reset);
  return () => {
    if (switchResetRegistry.get(key) === reset) switchResetRegistry.delete(key);
  };
}

export function listRegisteredConnectionSwitchResets(): readonly string[] {
  return [...switchResetRegistry.keys()];
}

/**
 * 활성 서버가 바뀔 때 동기적으로 호출한다.
 * 등록된 모든 `(다)` 미분리 스토어 초기화 콜백을 실행해 직전 서버의 자료가 새 서버 화면에 비치지 않게 막는다.
 */
export function resetUnmigratedStoresForConnectionSwitch(): void {
  for (const [key, reset] of [...switchResetRegistry]) {
    try {
      reset();
    } catch (error) {
      console.error(`[fleet-screen] connection-switch reset "${key}" failed`, error);
    }
  }
}

/** 테스트 전용 — 동적으로 등록한 전환 초기화 콜백을 비운다. */
export function clearRegisteredConnectionSwitchResetsForTest(): void {
  switchResetRegistry.clear();
}
