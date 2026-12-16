import { useId, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { ChevronGlyph } from "@fleet-console/ui/react";
import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import { getActiveServer } from "../../../../core/client/src/runtime/server-bucket.js";
import { DispatchFlowBlock, formatTimeRange } from "../../../execution/client/agent/chat/group/dispatch-flow.js";
import type { DispatchFlowGroup } from "../../../execution/client/agent/chat/group/dispatch-flow-model.js";
import { getGroupT } from "../../../execution/client/agent/chat/group/group-chat-i18n.js";
import { cardDraftKey, getQuickDraft } from "./command-board-store.js";

/**
 * 목표 상세 입력창 바로 위에 고정되는 목표 흐름 한 줄.
 * - 처음에는 펼친 상태로 시작한다. 접힌 머리는 최신 흐름 묶음의 시각과 현재 상태(dispatch liveStatus 문구·색)만 보인다.
 * - 누르면 위로 펼쳐 모든 묶음을 오래된 것부터 쌓는다(최신이 아래). 본문은 DispatchFlowBlock 임베드를 재사용한다.
 * - 대화 서랍과는 하나만 열린다(서랍 상태와 같은 저장소).
 */
export function ObjectiveFlowStrip({ groups, commodoreId, objectiveId, language, onOpenRecord, openLabel }: {
  groups: readonly DispatchFlowGroup[];
  commodoreId: string;
  objectiveId: string;
  language: "en" | "ko";
  onOpenRecord?: (() => void) | undefined;
  openLabel?: string | undefined;
}) {
  const gt = getGroupT(language);
  const server = useOptionalActiveServerStore() ?? getActiveServer();
  const { drawer } = getQuickDraft(cardDraftKey(commodoreId, objectiveId), server);
  const { flowOpen } = useSyncExternalStore(drawer.subscribe, drawer.read, drawer.read);
  const bodyId = useId();
  const scroll = useRef<HTMLDivElement>(null);

  // 펼칠 때는 최신 묶음(맨 아래)부터 보이게 한다.
  useLayoutEffect(() => {
    const el = scroll.current;
    if (flowOpen && el) el.scrollTop = el.scrollHeight;
  }, [flowOpen, groups.length]);

  const latest = groups.at(-1);
  if (!latest) return null;
  const status = latest.targets.find((target) => target.liveStatus)?.liveStatus ?? null;
  const time = formatTimeRange(latest.startedAt, latest.endedAt, language);

  return (
    <div className="command-board-sheet-flow" data-open={flowOpen}>
      <div className="command-board-sheet-fold command-board-sheet-flow-fold" id={bodyId} inert={!flowOpen} data-open={flowOpen}>
        <div className="command-board-sheet-fold-inner">
          <div className="command-board-sheet-flow-body" ref={scroll}>
            {groups.map((group) => (
              <DispatchFlowBlock key={group.id} group={group} language={language} embedded
                onOpenRecord={onOpenRecord} openLabel={openLabel} />
            ))}
          </div>
        </div>
      </div>
      <button type="button" className="command-board-sheet-flow-head" aria-expanded={flowOpen} aria-controls={bodyId}
        onClick={() => drawer.setFlowOpen(!flowOpen)}>
        <span className="command-board-sheet-flow-title">{gt("group.dispatch.flowTitle")}</span>
        {time ? (
          <>
            <span className="command-board-sheet-flow-sep" aria-hidden="true">·</span>
            <span className="command-board-sheet-flow-time">{time}</span>
          </>
        ) : null}
        <span className="command-board-sheet-flow-fill" />
        {status ? (
          <span className={`dispatch-flow-live-status is-${status.tone}`}>
            <span className="dispatch-flow-live-status-dot" aria-hidden="true" />
            <span>{gt("group.dispatch.liveStatusNow", { status: status.text })}</span>
          </span>
        ) : null}
        <ChevronGlyph direction="up" className="command-board-sheet-fold-chev" />
      </button>
    </div>
  );
}
