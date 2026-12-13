import type {
  DesktopBrowserActiveAction,
  DesktopBrowserChrome,
} from "@fleet-console/protocol/desktop/browser-chrome";

import type { ChromeControl, ChromeViewOnly } from "../../bridge/chrome.js";

function collectUniqueActors(names: readonly (string | null | undefined)[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const trimmed = raw?.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

/**
 * 지금 화면의 제어권. 사람이 쥔 스페이스를 보고 있으면 어느 탭에서든 `user` 다.
 * `agent` 는 에이전트가 스페이스를 쓰는 중(`driving`)이고 실제 작업 대상 탭이 있을 때 세운다:
 * - 현재 표시 탭이 실제 대상이면 `targetScope: "current-tab"` (페이지 차단 + FX + 커서)
 * - 다른 탭이 실제 대상이면 `targetScope: "other-tab"` (비차단 하단 칩 + 이동 버튼, FX·커서 없음)
 * 보기 전용은 null. 원격 조작(`viewOnly.control` 이고 실행 측이 붙음)은 로컬과 같은 가드·알약·커서를 세운다.
 */
export function chromeControlFor(
  chrome: DesktopBrowserChrome | null,
  spaceId: string,
  viewOnly: ChromeViewOnly | null,
  zoomFactor: number,
): ChromeControl | null {
  const interactiveRemote = viewOnly?.control === true && viewOnly.status === "connected";
  if (!chrome || !chrome.available || (viewOnly !== null && !interactiveRemote)) return null;
  const space = chrome.spaces.find((candidate) => candidate.id === spaceId);
  // 제어권을 모르는 Console(이 필드가 없는 옛 투영)에서는 가드를 세우지 않는다 — 풀어 줄 길이 그쪽에 없어 잠그면 사람이 그 탭을 쓸 수 없게 된다.
  if (!space || space.control === undefined) return null;
  const tabId = chrome.activeTabId;
  const spaceActions: readonly DesktopBrowserActiveAction[] =
    space.activeActions && space.activeActions.length > 0
      ? space.activeActions
      : space.activeAction
        ? [space.activeAction]
        : [];

  // 진행 중인 동작(`activeActions`)이 있으면 그 대상 탭을 우선하고, 없으면(작업 사이·구버전 서버) `agentTabIds`를 따른다.
  const activeTargetTabIds: string[] = [];
  if (spaceActions.length > 0) {
    for (const action of spaceActions) {
      if (!activeTargetTabIds.includes(action.tabId)) {
        activeTargetTabIds.push(action.tabId);
      }
    }
  } else {
    for (const id of space.agentTabIds) {
      if (!activeTargetTabIds.includes(id)) {
        activeTargetTabIds.push(id);
      }
    }
  }
  const isCurrentTabTarget = tabId !== null && activeTargetTabIds.includes(tabId);

  if (space.control === "user") {
    // C1(#3297): 비로그인 탭 단위 인계 중 다른 탭을 에이전트가 활성 조작 중이면 그 탭의 입력 가드를 유지한다.
    const tabScopedOtherAgentTab =
      space.controlScope === "tab"
      && typeof space.controlTabId === "string"
      && tabId !== null
      && tabId !== space.controlTabId
      && space.driving
      && isCurrentTabTarget;
    if (!tabScopedOtherAgentTab) {
      return {
        holder: "user",
        spaceId: space.id,
        reason: space.attention?.reason ?? null,
        ...(space.attention !== undefined ? { attention: space.attention } : {}),
        pointer: null,
      };
    }
  }
  if (!space.driving || activeTargetTabIds.length === 0) return null;

  if (isCurrentTabTarget) {
    const z = Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1;
    const pointer = space.pointer && space.pointer.tabId === tabId
      ? {
          x: space.pointer.x / z,
          y: space.pointer.y / z,
          kind: space.pointer.kind,
          seq: space.pointer.seq,
          actor: space.pointer.actor ?? "",
        }
      : null;
    const tabActions = spaceActions.filter((action) => action.tabId === tabId);
    const activeAction = tabActions.length > 0 ? tabActions[tabActions.length - 1]! : null;
    const currentTab = chrome.tabs.find((candidate) => candidate.id === tabId) ?? null;
    const fromActions = collectUniqueActors(tabActions.map((action) => action.actor));
    const fromOperators = collectUniqueActors(
      (space.activeOperators ?? [])
        .filter((op) => op.tabId === tabId)
        .map((op) => op.actor),
    );
    const activeActors = fromActions.length > 0
      ? fromActions
      : fromOperators.length > 0
        ? fromOperators
        : collectUniqueActors([currentTab?.activeActor, pointer?.actor]);
    const activeActor = activeActors[0] ?? null;

    return {
      holder: "agent",
      spaceId: space.id,
      reason: null,
      targetScope: "current-tab",
      targetTabId: tabId,
      ...(activeAction ? { activeAction } : {}),
      ...(activeActor ? { activeActor } : {}),
      ...(activeActors.length > 0 ? { activeActors } : {}),
      pointer,
    };
  }

  // 사람은 다른 탭을 보고 있고 에이전트는 `activeTargetTabIds`에서 작업 중(작업 중·작업 사이 모두).
  const activeAction = spaceActions.length > 0 ? spaceActions[spaceActions.length - 1]! : null;
  const targetTabId = activeAction?.tabId ?? activeTargetTabIds[activeTargetTabIds.length - 1] ?? null;
  const targetSet = new Set(activeTargetTabIds);
  const fromActions = collectUniqueActors(spaceActions.map((action) => action.actor));
  const fromOperators = collectUniqueActors(
    (space.activeOperators ?? [])
      .filter((op) => op.tabId !== null && targetSet.has(op.tabId))
      .map((op) => op.actor),
  );
  const fromTabs = collectUniqueActors(
    chrome.tabs
      .filter((candidate) => targetSet.has(candidate.id))
      .map((candidate) => candidate.activeActor),
  );
  const activeActors = fromActions.length > 0
    ? fromActions
    : fromOperators.length > 0
      ? fromOperators
      : fromTabs.length > 0
        ? fromTabs
        : collectUniqueActors([space.pointer?.actor]);
  const activeActor = activeActors[0] ?? null;

  return {
    holder: "agent",
    spaceId: space.id,
    reason: null,
    targetScope: "other-tab",
    ...(targetTabId ? { targetTabId } : {}),
    ...(activeAction ? { activeAction } : {}),
    ...(activeActor ? { activeActor } : {}),
    ...(activeActors.length > 0 ? { activeActors } : {}),
    pointer: null,
  };
}
