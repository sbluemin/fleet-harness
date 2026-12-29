import { useCallback, useMemo, useRef, useState } from "react";
import type { ConversationSpeaker } from "../../../execution/shared/conversation/types.js";
import { SIDEBAR_API_PATH, SIDEBAR_ORDER_API_PATH, type SidebarCommand, type SidebarLayout, type SidebarResponse } from "@fleet-console/protocol/features/workbench/shared/sidebar";
import { getActiveServer, requestServer } from "../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { refreshCommodoreList, replaceCommodoreList } from "../../../commodore/client/commodore-list.js";
import { adoptSidebar, useSidebarLayout } from "./sidebar-state.js";

/** 배치를 바꾼 응답은 목록의 지금 모습을 함께 싣는다. */
async function change(path: string, body: unknown, server: ServerStore | null): Promise<SidebarResponse> {
  const response = await requestServer(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, server);
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result?.error ?? "workbench_failed"), { status: response.status });
  replaceCommodoreList(result.commodores, server);
  adoptSidebar({ layout: result.sidebarLayout, order: result.order }, server);
  return result as SidebarResponse;
}

/** 왼쪽 목록의 행 순서를 저장한다. 사령관과 단체방의 id를 함께 받는다. */
export const saveSidebarOrder = (rowIds: readonly string[]): Promise<SidebarResponse> => change(SIDEBAR_ORDER_API_PATH, { commodoreIds: rowIds }, getActiveServer());

/** 공통 응답·SSE 합류 규칙으로 섹션 명령을 실행한다. */
export function useSidebarCommands() {
  const layout = useSidebarLayout();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const run = useCallback(async (command: SidebarCommand) => {
    if (pending.current) return null;
    const originServer = getActiveServer();
    pending.current = true; setBusy(true); setError(false);
    try {
      return await change(SIDEBAR_API_PATH, command, originServer);
    } catch {
      if (originServer === null || getActiveServer() === originServer) setError(true);
      return null;
    } finally {
      pending.current = false; setBusy(false);
      // 변경과 겹친 SSE 조회가 오래된 응답을 돌려줘도 마지막 조회로 합류한다.
      void refreshCommodoreList(originServer);
    }
  }, []);
  return { layout, error, busy, run };
}

/** 사령관이 속한 섹션 이름 — 섹션이 없거나 「섹션 없음」이면 null. */
export function commodoreSectionName(layout: SidebarLayout, commodoreId: string): string | null {
  const sectionId = layout.membership[commodoreId];
  return sectionId ? layout.sections.find((section) => section.id === sectionId)?.name ?? null : null;
}

/**
 * 사령관·TF 대화의 말풍선 머리 소속 칩 — 사령관 발화자의 섹션 이름. 사이드바 배치 스토어를 구독하므로 섹션 이름 변경·이동이
 * 열린 대화에 바로 반영된다. 발화자에 사령관 UUID가 없으면(1:1 대화의 자기 말) 이 대화의 사령관으로 읽는다.
 */
export function useCommodoreSpeakerSection(conversationCommodoreId: string | null = null): (speaker: ConversationSpeaker) => string | null {
  const layout = useSidebarLayout();
  return useMemo(() => (speaker: ConversationSpeaker) => {
    if (speaker.kind !== "commodore") return null;
    const id = speaker.commodoreId ?? conversationCommodoreId;
    return id ? commodoreSectionName(layout, id) : null;
  }, [layout, conversationCommodoreId]);
}

/** 원래 행 순서를 보존한다. 섹션이 없으면 제목 없는 평평한 목록 하나를 돌려준다. */
export function sectionedRows<T>(layout: SidebarLayout, rows: readonly T[], id: (row: T) => string): { id: string | null | undefined; rows: readonly T[] }[] {
  if (layout.sections.length === 0) return [{ id: undefined, rows }];
  return [
    ...layout.sections.map((section) => ({ id: section.id, rows: rows.filter((row) => layout.membership[id(row)] === section.id) })),
    { id: null, rows: rows.filter((row) => !layout.membership[id(row)]) },
  ];
}
