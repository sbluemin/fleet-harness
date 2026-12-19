import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { useConversationSurface } from "../../workspace/client/conversation/conversation-surface-store.js";
import { closeCommandBoard, useCommandBoardOpen } from "../../workspace/client/command-board/command-board-store.js";
import { closeStageView, useActiveStageViewId } from "../../workspace/client/conversation/stage-view-store.js";
import { AdmiralStarMotif } from "./admiral-star-motif.js";
import {
  ADMIRAL_SURFACE_ID,
  openAdmiralConversation,
  useAdmiralExperimentEnabled,
  useAdmiralSnapshot,
} from "./admiral-state.js";
import { getAdmiralT } from "./i18n.js";

export function AdmiralSidebarEntry({ compact }: { readonly compact: boolean }) {
  const enabled = useAdmiralExperimentEnabled();
  const locale = useConsoleLocale();
  const t = getAdmiralT(locale);
  const snap = useAdmiralSnapshot();
  const surface = useConversationSurface();
  const commandBoardOpen = useCommandBoardOpen();
  const activeStageViewId = useActiveStageViewId();

  if (!enabled) return null;

  const active = !commandBoardOpen && activeStageViewId === null && surface?.surfaceId === ADMIRAL_SURFACE_ID;
  const starState = snap.state?.star.state ?? "idle";
  const attentionTone = snap.state?.run.phase === "error" || snap.state?.star.reason === "admiral_turn_error" ? "coral" : "warn";
  const attentionCount = snap.state?.star.attentionCount ?? 0;

  const subtitle = starState === "attention"
    ? t("admiral.sidebarSubtitle.attention")
    : starState === "working"
      ? t("admiral.sidebarSubtitle.working")
      : starState === "complete"
        ? t("admiral.sidebarSubtitle.complete")
        : t("admiral.sidebarSubtitle.idle");

  const handleOpen = () => {
    closeCommandBoard();
    closeStageView();
    openAdmiralConversation();
  };

  return (
    <button
      type="button"
      className={`admiral-sidebar-entry${compact ? " is-compact" : ""}${active ? " is-active" : ""}`}
      aria-pressed={active}
      aria-label={`${t("admiral.name")} · ${subtitle}`}
      title={`${t("admiral.name")} · ${subtitle}`}
      data-testid="admiral-sidebar-entry"
      onClick={handleOpen}
    >
      <AdmiralStarMotif
        state={starState}
        size="sidebar"
        attentionTone={attentionTone}
        testId="admiral-sidebar-star-motif"
      />
      {!compact ? (
        <span className="admiral-sidebar-entry-text">
          <span className="admiral-sidebar-entry-title">{t("admiral.name")}</span>
          <span className={`admiral-sidebar-entry-sub is-${starState}${attentionTone === "coral" ? " is-coral" : ""}`}>
            {subtitle}
          </span>
        </span>
      ) : null}
      {attentionCount > 0 ? (
        <span className="admiral-sidebar-attention-badge" aria-hidden="true">
          {attentionCount}
        </span>
      ) : null}
    </button>
  );
}
