import { SwarmGlyph } from "../../../../../features/objectives/client/swarm-glyph.js";
import { useClusterIndex } from "../../../../../features/objectives/client/objective-clusters.js";
import { CommandBoardGlyph } from "../../../../../features/flow/client/command-board.js";
import { isNotStartedRow, useCommanderRows } from "../../../../../features/objectives/client/commanders/commander-rows.js";
import { useT } from "../../i18n/index.js";
import { getViewedTheaterId } from "../../integration/viewed-theater.js";
import { useRailEntries } from "../pane/pane-registry.js";
import { AttentionReason } from "./mobile-attention.js";
import { MobileArchivedFinished } from "./mobile-archived-finished.js";
import { MobileCommanderList } from "./mobile-commander-list.js";
import { attentionMovesFirst, entryIconOf, useMobileAttention } from "./mobile-destinations.js";
import { openApprovalList } from "../../../../../features/execution/client/approval/store.js";
import { MobileMarkedRow } from "./mobile-row-mark.js";
import { openMobilePluginDestination, setMobileDestination } from "./mobile-store.js";
import "./mobile-home.css";

function useCommodoreSessionsAttention(commodoreId: string) {
  const rows = useMobileAttention(commodoreId);
  const commanderRows = useCommanderRows(commodoreId, null);
  // 폰은 사령관의 직접 질문만 띠에 두고, 시작 전·진행·검토·완료 지휘관은 고정 정렬 하나의 목록으로 보여 준다.
  const sorted = commanderRows.sorted.filter((item) => !item.row.commodore);
  const commanderClusterIds = new Set(sorted.map((item) => item.layout.cluster.id));
  const attention = rows.filter((row) => row.kind !== "objectiveRecord")
    .filter((row) => row.kind === "approval" || !row.clusterId || !commanderClusterIds.has(row.clusterId));
  return { sorted, attention };
}

/** 사령관 세부 첫 화면의 「확인 필요 N」 수 — 지휘관 세션 화면 머리의 「확인 필요」 띠와 같은 기준으로 센다. */
export function useMobileCommodoreAttentionCount(commodoreId: string): number {
  return useCommodoreSessionsAttention(commodoreId).attention.length;
}

/**
 * 사령관 「지휘관 세션」 — 플러그인 확인 필요 띠, 정렬 가능한 지휘관 명단, 보관한 완료 목표의 입구.
 * 범위는 사령관 UUID다. 사람을 기다리는 지휘관도 명단에 남아 「답할 것 맨 위」 선호를 따른다.
 */
export function MobileCommodoreSessions({ commodoreId, leave }: { readonly commodoreId: string; readonly leave: (run: () => void) => void }) {
  const t = useT(true);
  const bindings = useRailEntries();
  const clusterIndex = useClusterIndex();
  const { sorted, attention } = useCommodoreSessionsAttention(commodoreId);
  const freshCount = sorted.filter((item) => isNotStartedRow(item.row)).length;
  const doneCount = sorted.filter((item) => item.row.glyph === "done").length;
  const settledSummary = [
    freshCount > 0 ? t("commanderTab.settledFresh", { n: freshCount }) : null,
    doneCount > 0 ? t("commanderTab.settledDone", { n: doneCount }) : null,
  ].filter((part): part is string => part !== null).join(" · ");
  return (
    <div className="mobile-commodore-sessions">
      {attention.length > 0 ? <>
        <div className="mobile-conv-section"><span>{t("mobile.home.attention")} {attention.length}</span></div>
        <div className="mobile-conv-attention">
          {attention.map((row) => <MobileMarkedRow key={row.key} mark={row.kind === "plugin" && row.clusterId ? clusterIndex.layouts.get(row.clusterId)?.cluster.row?.mark : undefined}>
            {row.kind === "approval" ? (
              <button type="button" data-press="r1" className="mobile-conv-row" onClick={() => leave(() => openApprovalList())}>
                <span className="mobile-conv-row-copy">
                  <span className="mobile-conv-row-top"><span className="mobile-conv-row-title">{row.title}</span></span>
                  <span className="mobile-conv-row-sub"><span className="mobile-conv-state is-awaiting"><AttentionReason row={row} /></span></span>
                </span>
              </button>
            ) : (
            <button type="button" data-press="r1" className="mobile-conv-row" onClick={() => leave(() => { if (attentionMovesFirst(bindings, row.entryId)) openMobilePluginDestination(row.entryId, getViewedTheaterId(), commodoreId); row.item.open(); })}>
              <span className="mobile-conv-row-av"><span className="mobile-conv-round is-static">{entryIconOf(bindings, row.entryId)}</span></span>
              <span className="mobile-conv-row-copy">
                <span className="mobile-conv-row-top"><span className="mobile-conv-row-title"><SwarmGlyph mode={row.clusterId ? clusterIndex.layouts.get(row.clusterId)?.cluster.executionMode : undefined} />{row.item.title}</span></span>
                <span className="mobile-conv-row-sub"><span className="mobile-conv-state is-awaiting"><AttentionReason row={row} /></span></span>
              </span>
            </button>
            )}
          </MobileMarkedRow>)}
        </div>
      </> : null}
      <MobileCommanderList key={commodoreId} rows={{ sorted }} leave={leave} hasAttention={attention.length > 0} />
      <button
        type="button"
        data-press="r1"
        className="mobile-commodore-board-link"
        onClick={() => leave(() => setMobileDestination({ kind: "command-board", commodoreId }))}
      >
        <span className="mobile-commodore-board-link-main">
          <CommandBoardGlyph size={16} />
          <span>{t("commandBoard.mobileOpenBoard")}</span>
        </span>
        <span className="mobile-commodore-board-link-meta">
          {settledSummary ? <span>{settledSummary}</span> : null}
          <span aria-hidden="true">→</span>
        </span>
      </button>
      <MobileArchivedFinished commodoreId={commodoreId} leave={leave} />
    </div>
  );
}
