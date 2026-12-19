import { parseFleetBrowserDeepLink, type FleetBrowserOpenTarget } from "@fleet-console/protocol/desktop";
import type { BridgeBrowserOpenHandoffEvent } from "../bridge/shell.js";

export interface BrowserOpenHandoffCoordinatorDeps {
  /** 화면에 이벤트를 전달하기 전에 메인 창을 앞으로 불러온다(컴패니언 활성화 시 메인 창 복귀 포함). */
  readonly onBeforeDeliver?: () => Promise<void> | void;
  /** 준비된 메인 창 문서로 `shell.openBrowserHandoff` 이벤트를 발행한다. */
  readonly emit: (payload: BridgeBrowserOpenHandoffEvent) => void;
  readonly log?: (message: string) => void;
}

export interface BrowserOpenHandoffCoordinator {
  enqueue(payload: BridgeBrowserOpenHandoffEvent): void;
  markDocumentReady(): void;
  markDocumentNotReady(): void;
}

/**
 * OS `fleet://` 링크를 플릿 브라우저 딥링크(`fleet://browser`)와 기존 원격 액세스 링크(`fleet://join`)로 분기한다.
 * `parseFleetBrowserDeepLink`가 일치할 때만 브라우저 핸드오프로 보내고, 그 외 링크는 기존 경로를 그대로 탄다.
 */
export function routeFleetProtocolLink(
  raw: string,
  handlers: {
    readonly onBrowserDeepLink: (target: FleetBrowserOpenTarget) => void;
    readonly onOtherLink: (raw: string) => void;
  },
): "browser" | "other" {
  const target = parseFleetBrowserDeepLink(raw);
  if (target !== null) {
    handlers.onBrowserDeepLink(target);
    return "browser";
  }
  handlers.onOtherLink(raw);
  return "other";
}

/**
 * 웹→앱 플릿 브라우저 열기 핸드오프(OS 딥링크 + 실행 중 관리 Desktop SSE)의 통합 조정자.
 * 문서가 아직 준비되지 않았으면 최신 1건만 보류했다가 `markDocumentReady()` 때 전달한다.
 */
export function createBrowserOpenHandoffCoordinator(
  deps: BrowserOpenHandoffCoordinatorDeps,
): BrowserOpenHandoffCoordinator {
  let documentReady = false;
  let hasEverBeenReady = false;
  let pending: BridgeBrowserOpenHandoffEvent | null = null;
  let delivering = false;
  let waking = false;

  const flush = async (): Promise<void> => {
    if (delivering) return;
    delivering = true;
    try {
      while (documentReady && pending !== null) {
        const current = pending;
        pending = null;
        try {
          await deps.onBeforeDeliver?.();
        } catch (error) {
          deps.log?.(`browser-open-handoff show failed: ${error instanceof Error ? error.message : String(error)}`);
          if (pending === null) pending = current;
          return;
        }
        if (!documentReady) {
          if (pending === null) pending = current;
          return;
        }
        deps.emit(current);
      }
    } finally {
      delivering = false;
    }
  };

  return {
    enqueue(payload) {
      pending = payload;
      if (documentReady) {
        void flush();
        return;
      }
      // 최초 부팅 완료 이후 메인 창이 닫혀 비준비 상태일 때는 창을 다시 띄워야 `markDocumentReady()`로 이어진다.
      if (hasEverBeenReady && !waking && !delivering) {
        waking = true;
        void Promise.resolve(deps.onBeforeDeliver?.()).then(
          () => {
            waking = false;
            if (documentReady && pending !== null) void flush();
          },
          (error) => {
            waking = false;
            deps.log?.(`browser-open-handoff wake failed: ${error instanceof Error ? error.message : String(error)}`);
          },
        );
      }
    },
    markDocumentReady() {
      hasEverBeenReady = true;
      documentReady = true;
      if (pending !== null) void flush();
    },
    markDocumentNotReady() {
      documentReady = false;
    },
  };
}
