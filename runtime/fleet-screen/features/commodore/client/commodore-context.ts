import { contextSources } from "@fleet-console/protocol/features/workspace/shared/context-origin";
import type { CommodoreRunStatus } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { ContextRailMeasure, ContextRailSession } from "../../workspace/shared/context-rail.js";
import type { getT } from "./i18n/index.js";

/** 메인 대화의 이름표와 별도 헤더가 없는 임베드의 레일은 같은 측정·압축 안내를 쓴다. */
export function commodoreContextSession(id: string, name: string, context: CommodoreRunStatus["context"], t: ReturnType<typeof getT>): ContextRailSession {
  const measure = measureOf(context);
  const footnote = measure?.compactAt !== undefined ? t("commodore.context.foot", { percent: Math.round((measure.compactAt / measure.max) * 100) }) : undefined;
  return { id, name, role: "commodore", measure, focus: true, ...(footnote ? { footnote } : {}) };
}

/** 호스트가 알려 준 컨텍스트를 레일 카드의 측정으로. 내역을 얻지 못한 세션(창을 모르는 카탈로그 모델 등)은 총량만 그린다. */
export function measureOf(context: CommodoreRunStatus["context"]): ContextRailMeasure | null {
  if (!context) return null;
  const detail = context.detail;
  // 내역이 있으면 카드의 합계와 칩·비율이 같은 수여야 한다 — 마지막 호출의 입력은 같은 창을 다른 자로 잰 값이다.
  const occupied = detail?.total ?? context.inputTokens;
  if (context.window <= 0 || (occupied <= 0 && !detail?.totalSource)) return null;
  return {
    occupied,
    ...contextSources(detail ?? {}),
    max: context.window,
    ...(context.compactAt !== undefined ? { compactAt: context.compactAt } : {}),
    ...(detail?.reserved !== undefined ? { reserved: detail.reserved } : {}),
    slices: detail?.slices ?? [],
    memoryFiles: detail?.memoryFiles ?? [],
    mcpTools: detail?.mcpTools ?? [],
    skills: detail?.skills ?? [],
  };
}
