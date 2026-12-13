import type { DesktopBrowserChrome } from "@fleet-console/protocol/desktop/browser-chrome";

import type { ChromeControl, ChromeViewOnly } from "../../bridge/chrome.js";

/**
 * 지금 화면의 제어권. 사람이 쥔 스페이스를 보고 있으면 어느 탭에서든 `user` 다.
 * `agent` 는 보는 탭이 그 스페이스 에이전트의 작업 탭이고 에이전트가 쓰는 중일 때뿐이다.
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
  if (space.control === "user") {
    // C1: 비로그인 탭 단위 인계 중 다른 탭을 에이전트가 활성 조작 중이면 그 탭의 입력 가드를 유지한다.
    const tabScopedOtherAgentTab =
      space.controlScope === "tab"
      && typeof space.controlTabId === "string"
      && tabId !== null
      && tabId !== space.controlTabId
      && space.driving
      && space.agentTabIds.includes(tabId);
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
  if (!space.driving || tabId === null || !space.agentTabIds.includes(tabId)) return null;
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
  const activeAction = space.activeAction && space.activeAction.tabId === tabId
    ? space.activeAction
    : null;
  return {
    holder: "agent",
    spaceId: space.id,
    reason: null,
    ...(activeAction ? { activeAction } : {}),
    pointer,
  };
}
