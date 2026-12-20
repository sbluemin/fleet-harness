import { useContext } from "react";
import { isFleetChromeStatus } from "@fleet-console/protocol/desktop/fleet-chrome";

import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { openSettingsSurface } from "../../settings/client/settings-door.js";
import { ConversationStageComposerContext } from "../../workspace/client/conversation/conversation-composer-focus.js";

/**
 * 플릿 크롬이 끊긴 자리에서 설정 → 브라우저로 가는 한 길.
 *
 * `@` 메뉴·보내지 못한 칩 안내·대화 속 도구 실패가 모두 이 문을 쓴다 — 같은 카드(`browser-fleet-chrome`)를 펼쳐 강조하고,
 * 설정을 닫으면 연 대화의 입력창으로 돌아간다.
 */

const CHROME_STATUS_ENDPOINT = "/api/v1/browser/chrome/status";
export const FLEET_CHROME_SETTINGS_ITEM_ID = "browser-fleet-chrome";
export const CHROME_DISCONNECTED_CODE = "chrome_disconnected";

/** `connected` 외에는 쓸 수 없다. `unavailable` 은 이 Console 에 플릿 크롬 경로가 없다(관리 Desktop 아님·상태를 못 읽음). */
export type FleetChromeAvailability = "connected" | "disconnected" | "notConnected" | "unavailable";

export async function readFleetChromeAvailability(server: Pick<ServerStore, "request"> | null | undefined): Promise<FleetChromeAvailability> {
  if (!server) return "unavailable";
  try {
    const response = await server.request(CHROME_STATUS_ENDPOINT, { cache: "no-store" });
    if (!response.ok) return "unavailable";
    const data: unknown = await response.json();
    if (!isFleetChromeStatus(data)) return "unavailable";
    if (data.connected) return "connected";
    // 설치된 판이 있으면 한때 연결됐던 것이다 — 「연결 끊김」. 없으면 아직 설정하지 않은 「미연결」.
    return data.installed && data.version !== null ? "disconnected" : "notConnected";
  } catch {
    return "unavailable";
  }
}

/** 도구 결과 요약(첫 줄 JSON)이 플릿 크롬 끊김 거절인가 — `fleet-chrome` MCP 의 거절 본문 모양이다. */
export function isChromeDisconnectedResult(summary: string | undefined): boolean {
  return typeof summary === "string" && /"error"\s*:\s*"chrome_disconnected"/.test(summary);
}

/**
 * 보내기 실패가 플릿 크롬 끊김 때문인가. 서버가 끊김을 직접 말했거나(`chrome_disconnected`), 크롬 칩이 실린 전송이 참조 오류로
 * 거절됐고 지금 크롬이 연결돼 있지 않을 때만 참이다 — 상태를 못 읽으면 일반 참조 안내로 남긴다.
 */
export async function isChromeSendFailure(
  code: string,
  references: readonly unknown[],
  server: Pick<ServerStore, "request"> | null | undefined,
): Promise<boolean> {
  if (code === CHROME_DISCONNECTED_CODE) return true;
  if (code !== "invalid_context_reference") return false;
  const hasChrome = references.some((ref) => typeof ref === "object" && ref !== null
    && (ref as { kind?: unknown }).kind === "tool" && (ref as { id?: unknown }).id === "chrome");
  if (!hasChrome) return false;
  const availability = await readFleetChromeAvailability(server);
  return availability === "disconnected" || availability === "notConnected";
}

/** 설정 → 브라우저의 플릿 크롬 카드를 연다. 대화 안에서 불렸으면 설정을 닫을 때 그 대화 입력창으로 돌아간다. */
export function openFleetChromeSettings(returnConversationId: string | null): void {
  openSettingsSurface("browser", {
    itemId: FLEET_CHROME_SETTINGS_ITEM_ID,
    ...(returnConversationId !== null ? { returnConversationId } : {}),
  });
}

/** 지금 대화 스테이지의 대화 키로 묶은 바로가기 — 스테이지 밖(서랍·컴패니언)이면 복귀 대상 없이 연다. */
export function useOpenFleetChromeSettings(): () => void {
  const conversationId = useContext(ConversationStageComposerContext);
  return () => openFleetChromeSettings(conversationId);
}
