import { useSyncExternalStore } from "react";
import { useClusterIndex } from "../../../../../features/workspace/client/objective-clusters.js";
import { useAvatarClaims } from "../../../../../features/workspace/client/avatars.js";
import { CommandBoardGlyph } from "../../../../../features/workspace/client/command-board/command-board.js";
import { useCommandBoardEnabled } from "../../../../../features/workspace/client/command-board/command-board-experiment.js";
import { isNotStartedRow, useCommanderRows } from "../../../../../features/workspace/client/commander-tab/commander-rows.js";
import { readCommodoreList, refreshCommodoreList, useCommodoreList } from "../../../../../features/commodore/client/commodore-list.js";
import { addCommodoreTheaterFromPath } from "../../../../../features/commodore/client/theaters-api.js";
import { useConsoleState } from "../../hooks/use-store.js";
import { useT } from "../../i18n/index.js";
import { describeTheaterRegistrationError } from "../../integration/failure-notices.js";
import { getViewedCommodoreId } from "../../integration/viewed-theater.js";
import { getActiveServer } from "../../runtime/server-bucket.js";
import { useRailEntries } from "../pane/pane-registry.js";
import { AttentionReason } from "./mobile-attention.js";
import { MobileArchivedFinished } from "./mobile-archived-finished.js";
import { MobileCommanderList } from "./mobile-commander-list.js";
import { attentionMovesFirst, entryIconOf, useMobileAttention } from "./mobile-destinations.js";
import { openApprovalList } from "../../../../../features/execution/client/approval/store.js";
import { MobileFolderSheet } from "./mobile-folder-sheet.js";
import { MobileIcon } from "./mobile-icons.js";
import { MobileMarkedRow } from "./mobile-row-mark.js";
import { getMobileListTheater, openMobilePluginDestination, pushMobileSheet, setMobileDestination, setMobileListTheater, subscribeMobileState } from "./mobile-store.js";
import { showMobileToast } from "./mobile-toast.js";
import "./mobile-home.css";

/** 사령관 세부 첫 화면의 「확인 필요 N」 수 — 플러그인 항목과 사람을 기다리는 세션을 모두 센다. */
export function useMobileCommodoreAttentionCount(commodoreId: string): number {
  return useMobileAttention(useConsoleState(), commodoreId).rows.length;
}

/**
 * 사령관 「지휘관 세션」 — 플러그인 확인 필요 띠, 정렬 가능한 지휘관 명단, 보관한 완료 목표의 입구.
 * 범위는 사령관 UUID다. 사람을 기다리는 지휘관도 명단에 남아 「답할 것 맨 위」 선호를 따른다.
 */
export function MobileCommodoreSessions({ commodoreId, leave }: { readonly commodoreId: string; readonly leave: (run: () => void) => void }) {
  const t = useT(true);
  const commandBoardEnabled = useCommandBoardEnabled();
  const state = useConsoleState();
  const bindings = useRailEntries();
  const clusterIndex = useClusterIndex();
  const { rows } = useMobileAttention(state, commodoreId);
  const commanderRows = useCommanderRows(commodoreId, null);
  // 폰은 사령관의 직접 질문만 띠에 두고, 시작 전·진행·검토·완료 지휘관은 고정 정렬 하나의 목록으로 보여 준다.
  const sorted = commanderRows.sorted.filter((item) => !item.row.commodore);
  const freshCount = sorted.filter((item) => isNotStartedRow(item.row)).length;
  const doneCount = sorted.filter((item) => item.row.glyph === "done").length;
  const commanderClusterIds = new Set(sorted.map((item) => item.layout.cluster.id));
  const attention = rows.filter((row) => row.kind !== "objectiveRecord")
    .filter((row) => row.kind === "approval" || !row.clusterId || !commanderClusterIds.has(row.clusterId));
  const settledSummary = [
    freshCount > 0 ? t("commanderTab.settledFresh", { n: freshCount }) : null,
    doneCount > 0 ? t("commanderTab.settledDone", { n: doneCount }) : null,
  ].filter((part): part is string => part !== null).join(" · ");
  const commodore = useCommodoreList().find((item) => item.commodoreId === commodoreId) ?? null;
  const theaters = commodore?.theaters ?? [];
  const activeListTheater = useSyncExternalStore(subscribeMobileState, () => getMobileListTheater(), () => getMobileListTheater());
  const selectedTheaterId = activeListTheater?.commodoreId === commodoreId && theaters.some((item) => item.theaterId === activeListTheater.theaterId)
    ? activeListTheater.theaterId
    : theaters.find((item) => item.status === "available")?.theaterId ?? null;
  const openAddTheater = () => {
    pushMobileSheet({
      kind: "custom",
      render: (dismiss) => (
        <MobileFolderSheet
          onClose={dismiss}
          onConfirm={(path) => {
            dismiss();
            const originServer = getActiveServer();
            void (async () => {
              try {
                const theaterId = await addCommodoreTheaterFromPath(commodoreId, path, originServer);
                if (!theaterId) return;
                await refreshCommodoreList(originServer);
                if (originServer !== null && getActiveServer() !== originServer) return;
                setMobileListTheater({ commodoreId, theaterId });
                const label = readCommodoreList(originServer).find((row) => row.commodoreId === commodoreId)?.theaters.find((row) => row.theaterId === theaterId)?.label;
                if (label) showMobileToast(t("mobile.toast.theaterAdded", { name: label }));
              } catch (error) {
                if (originServer === null || getActiveServer() === originServer) {
                  showMobileToast(describeTheaterRegistrationError(error, t));
                }
              }
            })();
          }}
        />
      ),
    });
  };
  // 지휘관 얼굴은 몽글 아바타다 — 아직 모습이 없는 키를 한 번 묶음째 뽑아 저장한다.
  useAvatarClaims();
  return (
    <div className="mobile-commodore-sessions">
      <section className="mobile-home-sessions-theaters" aria-label={t("theaterInbox.theaters.page")}>
        <div className="mobile-home-sessions-theaters-head">
          <span className="mobile-home-sessions-theaters-title">{t("theaterInbox.theaters.page")}</span>
          <button type="button" data-press="r1" className="mobile-home-theater-add" onClick={openAddTheater}>
            <MobileIcon name="plus" size={14} />
            <span>{t("theaterInbox.theaters.add")}</span>
          </button>
        </div>
        {theaters.length > 0 ? (
          <div className="mobile-home-sessions-theaters-chips" role="group" aria-label={t("theaterInbox.theaters.page")}>
            {theaters.map((theater) => (
              <button
                key={theater.theaterId}
                type="button"
                data-press="r1"
                className={`mobile-home-theater-chip${theater.status === "missing" ? " is-missing" : ""}`}
                aria-pressed={selectedTheaterId === theater.theaterId}
                onClick={() => setMobileListTheater({ commodoreId, theaterId: theater.theaterId })}
              >
                <MobileIcon name="theater" size={14} />
                <span>{theater.label}{theater.status === "missing" ? ` · ${t("theaterInbox.theaters.missing")}` : ""}</span>
              </button>
            ))}
          </div>
        ) : (
          <p className="mobile-home-sessions-theaters-empty">{t("theaterInbox.theaters.empty")}</p>
        )}
      </section>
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
            <button type="button" data-press="r1" className="mobile-conv-row" onClick={() => leave(() => { if (attentionMovesFirst(bindings, row.entryId)) openMobilePluginDestination(row.entryId, commodoreId, getViewedCommodoreId()); row.item.open(); })}>
              <span className="mobile-conv-row-av"><span className="mobile-conv-round is-static">{entryIconOf(bindings, row.entryId)}</span></span>
              <span className="mobile-conv-row-copy">
                <span className="mobile-conv-row-top"><span className="mobile-conv-row-title">{row.item.title}</span></span>
                <span className="mobile-conv-row-sub"><span className="mobile-conv-state is-awaiting"><AttentionReason row={row} /></span></span>
              </span>
            </button>
            )}
          </MobileMarkedRow>)}
        </div>
      </> : null}
      <MobileCommanderList key={commodoreId} rows={{ sorted }} leave={leave} hasAttention={attention.length > 0} />
      {commandBoardEnabled ? (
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
      ) : null}
      <MobileArchivedFinished commodoreId={commodoreId} leave={leave} />
    </div>
  );
}
