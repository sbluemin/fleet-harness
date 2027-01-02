import type { FlowLoop, FlowMessageEntry } from "./commander-flow-model.js";

/** 처음 마운트 시(교차 관찰자 첫 콜백 전) 바닥 쪽에 바로 실물로 세울 루프 수. */
export const INITIAL_REAL_TAIL_COUNT = 24;

/** 마크다운 원문에서 사용자 눈에 보이는 평문만 추출한다(화면 밖 글자판의 네이티브 찾기·드래그 복사 일치용). */
export function stripMarkdownToPlainText(markdown: string): string {
  if (!markdown) return "";
  return markdown
    .replace(/\r\n?/g, "\n")
    // 코드 펜스 표지(```lang / ```)는 걷고 내부 코드 줄은 그대로 남긴다.
    .replace(/^```[^\n]*\n?/gm, "")
    // 이미지 ![alt](url) → alt, 링크 [label](url) → label
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    // 제목(#)·인용(>) 접두어 제거
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s{0,3}>\s?/gm, "")
    // 인라인 코드·강조 기호 제거
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/(\*\*|__)([^\n]+?)\1/g, "$2")
    .replace(/~~([^\n]+?)~~/g, "$1")
    .replace(/(^|[^\w])\*([^*\n]+)\*(?!\w)/g, "$1$2")
    .trim();
}

/** 접힌 리본에 실제로 보이는 텍스트를 조합한다(네이티브 찾기·선택 복사 시 canary 리본과 같은 문자열 포함). */
export function buildRibbonPlateText(loop: FlowLoop, expandLabel: string, showActorNames = true): string {
  const parts: string[] = [loop.status === "stopped" ? "Ⅱ" : "✓", loop.prompt];
  const actors = showActorNames ? loop.miniActors.slice(0, 4).map((actor) => actor.name).filter(Boolean) : [];
  if (actors.length > 0) parts.push(actors.join(" → "));
  if (loop.durationLabel) parts.push(loop.durationLabel);
  if (expandLabel) parts.push(expandLabel);
  return parts.join(" ");
}

/** 실물 접힌 리본 단추(`aria-hidden` 장식 제외)와 같은 접근 이름을 조합한다. */
export function buildRibbonAccessibleName(loop: FlowLoop, expandLabel: string): string {
  const parts: string[] = [loop.prompt];
  if (loop.durationLabel) parts.push(loop.durationLabel);
  if (expandLabel) parts.push(expandLabel);
  return parts.join(" ");
}

/** 마크다운 본문이 진행선 지점 옆에서 접고 펼칠 만큼 긴 기록인지 판별한다(스트리밍·OpenUI 제외). */
export function isLongFlowRecord(text: string): boolean {
  if (!text || text.includes("```openui")) return false;
  const plain = stripMarkdownToPlainText(text);
  if (plain.length >= 240) return true;
  const nonEmptyLines = plain.split("\n").filter((line) => line.trim().length > 0);
  return nonEmptyLines.length >= 4;
}

/** 접힌 루프나 화면 밖 글자판에서 보존할 대표 메시지(최종 outcome 우선, 없으면 마지막 렌더 가능 지휘관 메모). */
export function resolveCollapsedLoopMessage(loop: FlowLoop): FlowMessageEntry | null {
  const isRenderable = (entry: FlowMessageEntry | null): entry is FlowMessageEntry =>
    entry !== null && (entry.streaming || entry.text.trim().length > 0 || !!entry.readMedia?.length || Boolean(entry.attachments?.length));
  if (isRenderable(loop.outcome)) return loop.outcome;
  for (let i = loop.commanderNotes.length - 1; i >= 0; i -= 1) {
    const note = loop.commanderNotes[i]!;
    if (isRenderable(note)) return note;
  }
  return null;
}

/**
 * 미측정 접힌 루프의 예상 높이(px). 실측 전 글자판 초기 높이에 쓰며,
 * 요소 폭(`containerWidth`)이 좁아지면 결과 본문의 줄바꿈 예상 줄 수를 늘린다.
 */
export function estimateLoopHeight(
  loop: FlowLoop,
  variant: "canvas" | "thread",
  containerWidth: number,
): number {
  let height = variant === "canvas" ? 41 : 40;
  if (loop.triggerMessage?.attachments?.length) {
    height += 56;
  }
  if (loop.errors.length > 0) {
    height += loop.errors.length * 88;
  }
  const summaryMessage = resolveCollapsedLoopMessage(loop);
  if (summaryMessage) {
    const plain = stripMarkdownToPlainText(summaryMessage.text);
    const effectiveWidth = Math.max(240, Math.min(containerWidth || 860, 860) - 96);
    const charsPerLine = Math.max(22, Math.floor(effectiveWidth / 7.4));
    let lines = 0;
    for (const line of plain.split("\n")) {
      lines += Math.max(1, Math.ceil(line.length / charsPerLine));
    }
    // gap(8) + 발화자 이름(22) + 말풍선 상하 패딩(26) + 줄 높이(22 × lines)
    height += 56 + Math.max(1, lines) * 22;
  }
  return Math.round(height);
}

/** 선택 시작·끝 루프 ID로부터 선택 범위가 걸친 모든 루프 ID 집합을 구한다(역방향 드래그 포함). */
export function computeSelectionLoopRange(
  loops: readonly FlowLoop[],
  anchorLoopId: string | null,
  focusLoopId: string | null,
): Set<string> {
  const result = new Set<string>();
  if (!anchorLoopId && !focusLoopId) return result;
  let aIdx = -1;
  let fIdx = -1;
  for (let i = 0; i < loops.length; i += 1) {
    const id = loops[i]!.id;
    if (id === anchorLoopId) aIdx = i;
    if (id === focusLoopId) fIdx = i;
  }
  if (aIdx === -1 && fIdx === -1) return result;
  if (aIdx === -1) {
    result.add(loops[fIdx]!.id);
    return result;
  }
  if (fIdx === -1) {
    result.add(loops[aIdx]!.id);
    return result;
  }
  const lo = Math.min(aIdx, fIdx);
  const hi = Math.max(aIdx, fIdx);
  for (let i = lo; i <= hi; i += 1) result.add(loops[i]!.id);
  return result;
}

export interface ResolveLoopModesInput {
  readonly loops: readonly FlowLoop[];
  readonly ioVisibleIds: ReadonlySet<string>;
  readonly alwaysRealIds: ReadonlySet<string>;
  /**
   * 현재 비어 있지 않은 선택(드래그 선택·window.find 결과)이 걸친 루프 ID 집합.
   * 이 집합에 든 루프는 대칭 동결된다: 실물이면 글자판으로 내리지 않고, 글자판이면 실물로 올리지 않아
   * 브라우저가 선택 노드나 찾기 커서를 놓치지 않게 보호한다.
   */
  readonly selectionLockedIds: ReadonlySet<string>;
  readonly prevModes: ReadonlyMap<string, boolean>;
  readonly ioReady: boolean;
}

/** 각 루프를 실물(`true`)로 그릴지 가벼운 글자판(`false`)으로 그릴지 결정한다. */
export function resolveLoopModes({
  loops,
  ioVisibleIds,
  alwaysRealIds,
  selectionLockedIds,
  prevModes,
  ioReady,
}: ResolveLoopModesInput): Map<string, boolean> {
  const next = new Map<string, boolean>();
  const tailStart = Math.max(0, loops.length - INITIAL_REAL_TAIL_COUNT);
  for (let i = 0; i < loops.length; i += 1) {
    const id = loops[i]!.id;
    // 선택이 걸린 루프는 직전 상태(실물/글자판 어느 쪽이든)를 동결해 노드 교체를 막는다.
    if (selectionLockedIds.has(id) && prevModes.has(id)) {
      next.set(id, prevModes.get(id)!);
      continue;
    }
    if (alwaysRealIds.has(id) || ioVisibleIds.has(id) || (!ioReady && i >= tailStart)) {
      next.set(id, true);
    } else {
      next.set(id, false);
    }
  }
  return next;
}

/** 실물↔글자판 전환 전후 기준 앵커 요소의 위치 차이를 스크롤 보정량(px)으로 계산한다. */
export function computeAnchorScrollAdjustment(anchorTopBefore: number, anchorTopAfter: number): number {
  const diff = anchorTopAfter - anchorTopBefore;
  return Math.abs(diff) >= 0.5 ? diff : 0;
}
