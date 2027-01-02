import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  WORLD_ADMIRAL_ACTOR_ID,
  type WorldActorPanelMode,
  type WorldActorSpec,
  type WorldAdmiralLiveState,
} from "../../shared/world-types.js";
import type { TheWorldClientDeps, WorldConversationInitialIntent, WorldConversationPartner } from "../deps.js";
import { playCompanionCall, playDistrictHover, playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT } from "../i18n/index.js";
import {
  addCompanionActorId,
  closeActorInteraction,
  openActorPanel,
  openActorPanelFromAdmiral,
  openAdmiralCommandRoom,
  openRoundtableMeeting,
  openRoundtableMeetingFromAdmiral,
  removeCompanionActorId,
  setAdmiralActivityOpen,
  setInspectedObjectiveId,
  suspendTheWorld,
  useWorldStore,
} from "../world-store.js";
import { blurStrandedHudControl } from "./use-world-shortcuts.js";
import { DrawerTool, useDrawerOrigin, WorldConversationDrawer } from "./world-conversation-drawer.js";
import { useWorldDrawerComposerFocus } from "./world-drawer-composer-focus.js";
import { useWorldDrawerResize } from "./world-drawer-resize.js";
import { WorldIcon } from "./world-icons.js";

const DRAWER_DRAFT_FIELD_SELECTOR =
  'textarea:not([disabled]):not([readonly]), input:not([disabled]):not([readonly]):not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="file"]):not([type="search"]), [contenteditable="true"], [contenteditable=""]';

function isPersistedCommodoreComposerField(el: HTMLElement): boolean {
  return (
    el.classList.contains("objectives-commodore-composer-input")
    || Boolean(el.closest(".objectives-commodore-composer"))
  );
}

function findVisibleDrawerDraftField(drawer: HTMLElement | null): HTMLElement | null {
  if (!drawer) return null;
  const fields = drawer.querySelectorAll<HTMLElement>(DRAWER_DRAFT_FIELD_SELECTOR);
  for (const el of fields) {
    if (el.dataset.worldDraftClean === "true") continue;
    // 사령관 채팅 컴포저 초안은 사령관별 외부 메모리에 유지되므로
    // 상단 HUD 이동·× 닫기·기억 서고 연속 인용을 막지 않는다.
    if (isPersistedCommodoreComposerField(el)) continue;
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
      if (el.value.trim().length > 0) return el;
    } else if (el.isContentEditable) {
      const text = (el.textContent ?? "").replace(/\u200b/g, "").trim();
      if (text.length > 0) return el;
    }
  }
  return null;
}

/**
 * 사령관·지휘관 드로어의 미전송 임시 폼 초안을 보호한다.
 *
 * - 언마운트 시 유실되는 미저장 폼 입력(예: 신경망 설명 편집 등)이 있으면
 *   초점을 옮기고 전환/닫기를 막는다.
 * - 사령관 채팅 컴포저 초안은 사령관별 외부 메모리에 보존되므로
 *   상단 HUD 전환·× 닫기·기억 서고 연속 인용을 차단하지 않는다.
 */
export function guardDrawerDraft(
  anchor: HTMLElement | null,
  onStatusBanner: ((msg: string) => void) | undefined,
  t: ReturnType<typeof getWorldT>,
): boolean {
  const root = anchor?.closest(".the-world-root") ?? anchor?.ownerDocument ?? null;
  const drawer = root?.querySelector<HTMLElement>(".the-world-drawer") ?? null;
  if (!drawer) return true;

  const visibleField = findVisibleDrawerDraftField(drawer);
  if (visibleField) {
    visibleField.focus({ preventScroll: false });
    onStatusBanner?.(t("theWorld.hud.draftProtectedToast"));
    return false;
  }

  return true;
}

export interface WorldPanelModalProps {
  readonly actor: WorldActorSpec | null;
  readonly actors?: readonly WorldActorSpec[] | undefined;
  readonly mode: WorldActorPanelMode;
  readonly inspectedObjectiveId: string | null;
  readonly deps: TheWorldClientDeps;
  readonly admiralLive?: WorldAdmiralLiveState | null | undefined;
  readonly onSwitchActor?: ((actor: WorldActorSpec, mode: WorldActorPanelMode) => void) | undefined;
  readonly onDrilldownFromAdmiral?: ((
    commodoreId: string,
    options?: { readonly askId?: string | undefined; readonly objectiveId?: string | undefined },
  ) => void) | undefined;
  readonly onOpenObjectiveFromAdmiral?: ((objectiveId: string, commodoreId?: string | null) => void) | undefined;
  readonly onOpenTaskforceFromAdmiral?: ((taskforceId: string) => void) | undefined;
  readonly onStatusBanner?: ((msg: string) => void) | undefined;
}

/**
 * 제독, 사령관, 지휘관과의 대화 서랍. 안쪽은 콘솔의 대화를 그대로 쓰고, 여기서는 월드에서만 달라지는 길을 정한다.
 * 상대를 바꾸면 카메라가 그 사람에게 가고, 대화 속에서 연 것은 연 곳으로 돌아올 수 있다.
 */
export const WorldPanelModal = memo(function WorldPanelModal({
  actor,
  actors,
  mode,
  inspectedObjectiveId,
  deps,
  admiralLive,
  onSwitchActor,
  onDrilldownFromAdmiral,
  onOpenObjectiveFromAdmiral,
  onOpenTaskforceFromAdmiral,
  onStatusBanner,
}: WorldPanelModalProps) {
  const t = getWorldT(deps.commodore.language());
  const store = useWorldStore();
  const isAdmiral = actor === null || actor.id === WORLD_ADMIRAL_ACTOR_ID;
  const actorId = isAdmiral ? WORLD_ADMIRAL_ACTOR_ID : actor.id;
  const isCommodore = !isAdmiral && actor.role === "commodore" && Boolean(actor.commodoreId);
  const objectiveId = isAdmiral
    ? null
    : inspectedObjectiveId ?? (isCommodore ? null : actor.rootObjectiveId ?? actor.objectiveId ?? null);
  const commodoreId = isAdmiral
    ? null
    : actor.commodoreId ?? (objectiveId ? deps.resolveObjectiveCommodoreId?.(objectiveId) ?? null : null);
  const partner = useMemo<WorldConversationPartner>(
    () => objectiveId !== null ? { kind: "objective", id: objectiveId }
      : isCommodore && commodoreId !== null ? { kind: "commodore", id: commodoreId }
      : { kind: "admiral" },
    [commodoreId, isCommodore, objectiveId],
  );
  const partnerKey = partner.kind === "admiral" ? partner.kind : `${partner.kind}:${partner.id}`;

  const drawerRef = useRef<HTMLElement | null>(null);
  const resize = useWorldDrawerResize(drawerRef);
  const guard = useCallback(() => guardDrawerDraft(drawerRef.current, onStatusBanner, t), [onStatusBanner, t]);

  // 제독의 활동은 월드가 기억해 돌아왔을 때 다시 펴고, 나머지는 상대가 바뀌면 접는다.
  const [openPanel, setOpenPanel] = useState<string | null>(null);
  const wantsGoals = mode === "goals" && partner.kind === "commodore";
  useEffect(() => { setOpenPanel(wantsGoals ? partnerKey : null); }, [partnerKey, wantsGoals]);
  const panelOpen = isAdmiral ? store.admiralActivityOpen : openPanel === partnerKey;
  const setPanelOpen = useCallback((open: boolean) => {
    if (isAdmiral) setAdmiralActivityOpen(open);
    else setOpenPanel(open ? partnerKey : null);
  }, [isAdmiral, partnerKey]);

  const close = useCallback(() => {
    if (!guard()) return;
    const worldRoot = drawerRef.current?.closest<HTMLElement>(".the-world-root") ?? null;
    closeActorInteraction();
    blurStrandedHudControl(worldRoot);
    window.requestAnimationFrame(() => blurStrandedHudControl(worldRoot));
  }, [guard]);

  usePopupDismiss({
    open: true,
    surfaceRef: drawerRef,
    dismissOnOutsidePointer: false,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      if (reason === "escape") {
        const target = event?.target instanceof HTMLElement ? event.target : null;
        if (
          target
          && drawerRef.current?.contains(target)
          && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)
        ) {
          target.blur();
          // 점호 중 저절로 초점을 받은 사령관 입력창은 쓰던 글이 남으므로 Esc 한 번으로 닫고 점호로 돌아간다.
          if (!(store.standupOpen && isPersistedCommodoreComposerField(target))) return;
        }
        if (panelOpen) {
          setPanelOpen(false);
          return;
        }
      }
      close();
    },
  });

  const commodoreActors = useMemo(
    () => (actors ?? []).filter((item) => item.role === "commodore" && Boolean(item.commodoreId)),
    [actors],
  );
  const switchTo = useCallback((target: WorldActorSpec) => {
    if (target.id === actorId && objectiveId === null) return;
    if (!guard()) return;
    playDistrictHover();
    if (target.id === actorId) setInspectedObjectiveId(null);
    else if (onSwitchActor) onSwitchActor(target, "chat");
    else openActorPanel(target.id, "chat", null);
  }, [actorId, guard, objectiveId, onSwitchActor]);
  const pickCommodore = useCallback((id: string) => {
    const target = commodoreActors.find((item) => item.commodoreId === id);
    if (target) switchTo(target);
    else if (guard()) openActorPanel(`commodore:${id}`, "chat", null);
  }, [commodoreActors, guard, switchTo]);
  const pickTaskforce = useCallback((id: string) => {
    if (!guard()) return;
    playDistrictHover();
    openRoundtableMeeting(id);
  }, [guard]);
  const from = store.drawerReturnStack.at(-1);
  const pickAdmiral = useCallback(() => {
    if (isAdmiral || !guard()) return;
    playDistrictHover();
    openAdmiralCommandRoom(from?.kind === "admiral" ? { openActivity: from.activityOpen } : undefined);
  }, [from, guard, isAdmiral]);

  const openObjective = useCallback((id: string, ownerId?: string | null) => {
    if (isCommodore && (ownerId == null || ownerId === commodoreId)) {
      setInspectedObjectiveId(id);
      return;
    }
    playDistrictSelect();
    if (isAdmiral && onOpenObjectiveFromAdmiral) {
      onOpenObjectiveFromAdmiral(id, ownerId);
      return;
    }
    const owner = ownerId ?? deps.resolveObjectiveCommodoreId?.(id) ?? null;
    if (owner) {
      if (isAdmiral) openActorPanelFromAdmiral(`commodore:${owner}`, "chat", id);
      else openActorPanel(`commodore:${owner}`, "chat", id);
      return;
    }
    deps.openObjectiveInConsole("", id);
    suspendTheWorld();
  }, [commodoreId, deps, isAdmiral, isCommodore, onOpenObjectiveFromAdmiral]);
  const openCommodore = useCallback((
    id: string,
    options?: { readonly askId?: string | undefined; readonly objectiveId?: string | undefined },
  ) => {
    if (!isAdmiral) {
      if (options?.objectiveId) openObjective(options.objectiveId, id);
      else pickCommodore(id);
      return;
    }
    playDistrictSelect();
    if (onDrilldownFromAdmiral) {
      onDrilldownFromAdmiral(id, options);
      return;
    }
    openActorPanelFromAdmiral(`commodore:${id}`, "chat", options?.objectiveId ?? null);
    if (options?.askId) deps.focusCommodoreAsk?.(id, options.askId);
  }, [deps, isAdmiral, onDrilldownFromAdmiral, openObjective, pickCommodore]);
  const openTaskforce = useCallback((id: string) => {
    if (!isAdmiral) {
      pickTaskforce(id);
      return;
    }
    playDistrictSelect();
    if (onOpenTaskforceFromAdmiral) onOpenTaskforceFromAdmiral(id);
    else openRoundtableMeetingFromAdmiral(id);
  }, [isAdmiral, onOpenTaskforceFromAdmiral, pickTaskforce]);

  // Alt와 좌우 방향키로 옆 사령관에게 간다. 글자를 쓰는 동안에는 단어 이동에 양보한다.
  useEffect(() => {
    if (!isCommodore || commodoreActors.length < 2) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (document.documentElement.hasAttribute("data-modal-open")) return;
      if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
      if (event.target instanceof HTMLElement) {
        const tag = event.target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.target.isContentEditable) return;
      }
      const at = commodoreActors.findIndex((item) => item.id === actorId);
      if (at < 0) return;
      event.preventDefault();
      event.stopPropagation();
      const step = event.key === "ArrowRight" ? 1 : -1;
      switchTo(commodoreActors[(at + step + commodoreActors.length) % commodoreActors.length]!);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [actorId, commodoreActors, isCommodore, switchTo]);

  useWorldDrawerComposerFocus({
    drawerRef,
    enabled: mode !== "info",
    blocked: panelOpen,
    focusKey: `${actorId}:${inspectedObjectiveId ?? ""}:${mode}:${store.drawerFocusSeq}`,
  });

  const drawerOrigin = useDrawerOrigin(deps, guard);
  // 사령관의 대화에서 연 목표는 먼저 그 사령관에게 돌아간다.
  const origin = isCommodore && inspectedObjectiveId
    ? {
        label: t("theWorld.drawer.backToCommodore"),
        icon: <WorldIcon name="chat" size={12} tone="inherit" />,
        onBack: () => setInspectedObjectiveId(null),
      }
    : drawerOrigin;

  const objectiveTitle = deps.useObjectiveSummary?.(objectiveId)?.title ?? deps.useObjectiveTitle?.(objectiveId) ?? null;
  const name = isAdmiral ? t("theWorld.admiral.commandRoom") : objectiveId !== null ? objectiveTitle ?? actor.name : actor.name;
  const openInConsole = isAdmiral
    ? deps.openAdmiralInConsole
    : objectiveId !== null
      ? () => { deps.openObjectiveInConsole(commodoreId ?? "", objectiveId); suspendTheWorld(); }
      : commodoreId !== null
        ? () => { deps.openCommodoreInConsole(commodoreId, { tab: "log" }); suspendTheWorld(); }
        : undefined;
  const isCompanion = !isAdmiral && store.companionActorIds.includes(actor.id);
  const initialIntent: WorldConversationInitialIntent = mode === "goals" ? "goals" : isCommodore && mode === "info" ? "map" : "chat";

  return (
    <WorldConversationDrawer
      deps={deps}
      drawerRef={drawerRef}
      resize={resize}
      label={t("theWorld.drawer.aria", { name })}
      partner={partner}
      origin={origin}
      panelOpen={panelOpen}
      onPanelOpen={setPanelOpen}
      onPickAdmiral={pickAdmiral}
      onPickCommodore={pickCommodore}
      onPickTaskforce={pickTaskforce}
      onOpenCommodore={openCommodore}
      onOpenTaskforce={openTaskforce}
      onOpenObjective={openObjective}
      onClose={close}
      attributes={{
        "data-testid": isAdmiral ? "world-drawer-admiral" : undefined,
        "data-admiral-star-state": isAdmiral ? admiralLive?.starState ?? "idle" : undefined,
        "data-inspected-objective-id": objectiveId ?? undefined,
      }}
      tools={(
        <>
          {isCommodore && objectiveId === null ? (
            <DrawerTool
              icon="approach"
              label={isCompanion ? t("theWorld.companion.endWalk") : t("theWorld.companion.walkTogether")}
              pressed={isCompanion}
              testId="world-drawer-walk"
              onClick={() => {
                if (isCompanion) {
                  removeCompanionActorId(actorId);
                  playDistrictSelect();
                } else {
                  addCompanionActorId(actorId);
                  playCompanionCall();
                }
              }}
            />
          ) : null}
          {openInConsole ? (
            <DrawerTool
              icon="portalExit"
              label={t("theWorld.drawer.openInConsole")}
              name={isAdmiral ? t("theWorld.admiral.openInConsoleAria") : t("theWorld.drawer.openInConsoleAria", { name })}
              testId="world-drawer-open-in-console"
              onClick={() => {
                playDistrictSelect();
                openInConsole();
              }}
            />
          ) : null}
        </>
      )}
    >
      {isAdmiral ? deps.renderAdmiralConversation?.() ?? null : deps.renderActorConversation({
        actor,
        inspectedObjectiveId,
        initialIntent,
        onOpenObjective: openObjective,
        onOpenCommodore: pickCommodore,
        onClose: close,
      })}
    </WorldConversationDrawer>
  );
});
