import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { useProvidedFeatureRegistry } from "../../../core/client/src/integration/feature-registry-context.js";
import { useConversationSurface } from "../../workspace/client/conversation/conversation-surface-store.js";
import {
  clearCommandBoardWorldReturn,
  closeCommandBoard,
  useCommandBoardOpen,
} from "../../workspace/client/command-board/command-board-store.js";
import { closeStageView, useActiveStageViewId } from "../../workspace/client/conversation/stage-view-store.js";
import { AdmiralAvatar } from "./admiral-avatar.js";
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
  const theWorld = useProvidedFeatureRegistry()?.theWorld;

  if (!enabled) return null;

  const active = !commandBoardOpen && activeStageViewId === null && surface?.surfaceId === ADMIRAL_SURFACE_ID;
  const starState = snap.state?.star.state ?? "idle";
  const activity = snap.state?.run.step ?? null;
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
    if (theWorld?.getContext() === "world") {
      clearCommandBoardWorldReturn();
      openAdmiralConversation({ focusComposer: false });
      theWorld.openAdmiral();
      return;
    }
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
      data-star-state={starState}
      onClick={handleOpen}
    >
      <AdmiralAvatar
        state={starState}
        activity={activity}
        attentionTone={attentionTone}
        size={40}
        decorative
        testId="admiral-sidebar-avatar"
      />
      {!compact ? (
        <span className="admiral-sidebar-entry-title">{t("admiral.name")}</span>
      ) : null}
      {attentionCount > 0 ? (
        <span
          className={`admiral-sidebar-attention-badge${attentionTone === "coral" ? " is-coral" : ""}`}
          aria-hidden="true"
        >
          {attentionCount}
        </span>
      ) : starState !== "idle" ? (
        <span
          className={`admiral-sidebar-status-dot is-${starState}${attentionTone === "coral" ? " is-coral" : ""}`}
          aria-hidden="true"
        />
      ) : null}
    </button>
  );
}
