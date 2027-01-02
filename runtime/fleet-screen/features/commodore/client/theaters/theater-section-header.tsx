import { useMachine } from "../../../../core/client/src/runtime/machine-scope.js";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { usePopupLayer } from "@fleet-console/ui/popup-layer";
import { LiveSweep } from "@fleet-console/ui/live-sweep";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/commodore/shared/avatars";

import { useCommodoreUnreadCounts } from "../commodore-reads.js";
import { useTaskforceUnreadCount } from "../taskforce/state.js";
import { taskforceT } from "../taskforce/i18n.js";
import { useCommodoreRetryPhase, useCommodoreRetryWakeAt } from "../commodore-state.js";
import { clockTime } from "../commodore-chat.js";
import { getT as getCommodoreT } from "../i18n/index.js";
import { useConsoleLocale, useT } from "../../../../core/client/src/i18n/index.js";
import type { TheaterInfo } from "../../../../core/client/src/integration/types.js";
import { ComputerUseStopButton, useCommodoreBrowserUse, useCommodoreComputerOperators, useCommodoreComputerUse } from "../../../computer-use/client/computer-screen-share.js";
import { openBrowserHandoffTab, useCommodoreBrowserHandoff } from "../../../browser/client/browser-surface.js";
import { AnchoredAvatarEditor, KeyedAvatar } from "../avatars/avatars.js";
import { focusStageDraft } from "../../../workbench/client/conversation/conversation-composer-focus.js";
import { useLongPress } from "@fleet-console/ui/long-press";
import { useTheaterContributionMark, useTheaterHeaderLive, useTheaterHeaderSelected } from "./theater-contributions.js";
import { SidebarToolUseTitle } from "../../../workbench/client/sidebar/tool-use-title.js";

/**
 * 사이드바 머리 한 줄 — 사령관 section 이 `TheaterInfo` 모양으로 선다. `id` 와 `commodore.id` 는 그 사령관 UUID 이고,
 * 별칭은 사령관 목록의 값이다. Theater 목록에서 주인을 찾지 않는다. 사령관이 없는 Theater 행이면 `commodore` 가 없다.
 */
export type SideBarHead = TheaterInfo & { readonly commodore?: { readonly id: string; readonly alias?: string } };

/** 머리의 별칭 편집 — 한 번에 한 머리만 그 자리에서 편집한다. 끝낼 때 undefined 는 취소, null 은 해제다. */
export interface TheaterAliasEditing {
  readonly clampAlias: (value: string) => string;
  readonly editingAlias: boolean;
  readonly onStartAliasEdit: (theaterId: string) => void;
  readonly onFinishAliasEdit: (theaterId: string, alias: string | null | undefined) => void;
}

/** 「사령관 설정」 — 머리의 아바타 자리에 우측 패널 머리와 같은 아바타 편집기를 띄운다. 사령관 행만 받는다. */
export interface TheaterAvatarEditing {
  readonly editingAvatar?: boolean;
  /** 「사령관 설정」을 누를 때마다 바뀐다 — 「되돌리기」 줄이 떠 있는 동안 다시 눌러도 편집기가 새로 열린다. */
  readonly avatarEditRequest?: number;
  readonly onFinishAvatarEdit?: (theaterId: string) => void;
}

export interface TheaterSectionHeaderProps extends TheaterAliasEditing, TheaterAvatarEditing {
  readonly accessory?: ReactNode;
  readonly taskforce?: Parameters<typeof useTaskforceUnreadCount>[0];
  /** 명부가 보낸 상태. 있으면 화면의 사령관 상점 대신 이 값을 그린다. 도구 사용과 읽은 자리는 서버 범위에서 그대로 읽는다. */
  readonly presentation?: { readonly live: boolean; readonly mark: ReactNode; readonly needsRetry: boolean; readonly handoff: { readonly reason: string; readonly onOpen: () => void } | null };
  /** 지금은 열 수 없는 머신의 줄이다. */
  readonly unavailable?: boolean;
  readonly theater: SideBarHead;
  readonly active: boolean;
  readonly lastResponse: string | undefined;
  /** 표식(아바타) 단추가 직접 대화를 열 때도 「활성 사령관을 다시 골랐다」를 알린다 — 이름 쪽 활성화는 `onOpenInbox` 가 알린다. */
  readonly onReselect?: () => void;
  /** 표식(아바타) 단추로 사령관 대화를 열 때(첫 선택·전환 포함) 부른다. */
  readonly onMarkSelect?: () => void;
  readonly showStatusLiveTick: boolean;
  /**
   * 사람에게 넘긴 기준·검토·후속이 이 사령관에 있다 — 접힌 머리라도 아바타에 결정 상태를 남긴다.
   * 펼친 목록의 줄과 같은 묶음 판정이라, 답하기 전까지 열람으로 지워지지 않는다. TF 행에는 쓰지 않는다.
   */
  readonly hasPersonDecision?: boolean;
  readonly liveOverride?: boolean;
  /** TF 행은 TF 화면 열림으로 `is-current` 를 안다 — 사령관 기여(사령관 대화만 응답)는 TF id 에 늘 false 다. */
  readonly selectedOverride?: boolean;
  readonly dragging: boolean;
  readonly dropTarget: boolean;
  readonly dragOffsetY: number;
  /** 머리를 눌렀을 때 — 그 사령관의 대화를 연다. */
  readonly onOpenInbox: (theater: SideBarHead, returnFocus: HTMLElement | null) => void;
  /** 이 머리의 사령관 메뉴를 연다 — 우클릭은 커서 한 점이 앵커고, 키·길게 누르기는 머리가 앵커다. */
  readonly onContextMenu: (anchor: DOMRect, returnFocus: HTMLElement | null, focusFirst?: boolean) => void;
  /** 열린 사령관 메뉴가 이 머리를 대상으로 한다 — 활성이 아닌 사령관에서도 열리므로 머리가 대상을 말한다. */
  readonly menuTarget: boolean;
  readonly onPointerDragStart: (event: ReactPointerEvent<HTMLDivElement>, theaterId: string) => void;
  /** 사령관 아바타 자리 대체 — TF 행은 멤버 아바타 묶음을 세운다. 없으면 사령관 아바타다. */
  readonly avatarOverride?: ReactNode;
  /** 구역이 아닌 줄은 올렸을 때의 말이 다르다. */
  readonly titleOverride?: string | undefined;
}

// 기록 사건이 먼저 오고 다음 렌더에서 말풍선의 노출을 잰다. 그 사이 바로 읽힌 답은
// 숫자·이름 굵기·접근성 이름에 한 프레임도 올리지 않는다. 이미 보이는 수는 즉시 갱신한다.
function useVisibleReplyCount(count: number) {
  const pending = count > 0;
  const [visible, setVisible] = useState(pending);
  useEffect(() => {
    if (!pending) { setVisible(false); return; }
    if (visible) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setVisible(true));
    });
    return () => cancelAnimationFrame(frame);
  }, [pending, visible]);
  return visible ? count : 0;
}

export function TheaterSectionHeader({
  accessory,
  taskforce,
  presentation,
  unavailable = false,
  theater,
  active,
  lastResponse,
  onReselect,
  onMarkSelect,
  editingAlias,
  clampAlias,
  showStatusLiveTick,
  hasPersonDecision = false,
  liveOverride,
  selectedOverride,
  dragging,
  dropTarget,
  dragOffsetY,
  onOpenInbox,
  onContextMenu,
  menuTarget,
  onStartAliasEdit,
  onFinishAliasEdit,
  onPointerDragStart,
  avatarOverride,
  titleOverride,
  editingAvatar = false,
  avatarEditRequest = 0,
  onFinishAvatarEdit,
}: TheaterSectionHeaderProps) {
  const t = useT();
  // 사령관 카드 — 아바타와 이름 아래에 사령관의 마지막 응답만 싣는다.
  const suppressClickRef = useRef(false);
  const activateRef = useRef<HTMLButtonElement | null>(null);
  // 플러그인 표식(자율 운영의 사령관 글리프)이 있으면 이니셜 칩 자리에 선다. 운영자가 일하는 동안 이름에 라이브 물결이 흐른다.
  const contributionId = presentation ? `remote:${theater.id}` : theater.id;
  const contributionSummary = useMemo(() => ({ id: contributionId, label: theater.label }), [contributionId, theater.label]);
  const contributedMark = useTheaterContributionMark(contributionSummary);
  // 자기 아바타를 가진 행(TaskForce)은 사령관 표식을 받지 않는다 — 표식이 TF id를 사령관으로 그리지 않게 한다.
  // 「사령관 설정」 중에는 표식 자리에도 고치는 아바타가 선다 — 미리보기가 보일 자리가 있어야 한다. 표식(사령관 글리프)을
  // 대신할 때는 그 글리프와 같은 크기·진급 모양으로 그려, 고르기 전의 얼굴이 행에서 달라 보이지 않게 한다.
  const ownMark = presentation ? presentation.mark : contributedMark;
  const mark = avatarOverride || editingAvatar ? null : ownMark;
  const editingInMarkSlot = editingAvatar && !avatarOverride && ownMark !== null;
  const contributedLive = useTheaterHeaderLive(contributionId);
  const live = presentation?.live ?? liveOverride ?? contributedLive;
  const contributedSelected = useTheaterHeaderSelected(contributionId);
  const selected = selectedOverride ?? contributedSelected;
  // 별칭 편집을 키(Enter·Esc)로 마치면 포커스가 머리로 돌아온다. 다른 곳을 눌러 끝냈으면(blur) 그 자리의 포커스를 빼앗지 않는다.
  const wasEditingRef = useRef(editingAlias);
  const keyFinishRef = useRef(false);
  useEffect(() => {
    if (wasEditingRef.current && !editingAlias && keyFinishRef.current) activateRef.current?.focus({ preventScroll: true });
    if (!editingAlias) keyFinishRef.current = false;
    wasEditingRef.current = editingAlias;
  }, [editingAlias]);
  const displayName = theater.commodore?.alias ?? theater.label;
  // 대화가 없는 사령관은 둘째 줄을 비운다 — 빈 상태 문구를 행마다 되풀이하지 않고 이름 한 줄로 선다. 작업 중 물결과 도구 줄은 그대로다.
  const summaryText = lastResponse && lastResponse.length > 0 ? lastResponse : null;
  // 사령관이 자기 세션으로 플릿 브라우저·컴퓨터를 쓰는 동안 제목이 지휘관 행과 같은 제어 시그니처 톤·물결로 그 상태를 말한다.
  // 그 사령관의 목표가 쓰는 것은 목표 줄의 몫이고, 자기 아바타를 가진 행(TaskForce)은 사령관이 아니다.
  const ownCommodoreId = avatarOverride ? null : theater.commodore?.id ?? null;
  const browsing = useCommodoreBrowserUse(ownCommodoreId);
  // 컴퓨터 조작이 브라우저보다 우선해 말한다 — 목표 줄이 한 줄에 하나만 말하는 것(컴퓨터 → 브라우저)과 같다.
  const localCommodoreId = presentation ? null : ownCommodoreId;
  const server = useMachine();
  const locale = useConsoleLocale();
  const retryPhase = useCommodoreRetryPhase(localCommodoreId);
  const retryWakeAt = useCommodoreRetryWakeAt(localCommodoreId);
  const commodoreT = getCommodoreT(locale);
  const retryLabel = presentation
    ? (presentation.needsRetry ? commodoreT("commodore.retry.needed") : null)
    : retryPhase === "needed"
      ? commodoreT("commodore.retry.needed")
      : retryPhase === "retrying"
        ? (retryWakeAt !== undefined
          ? commodoreT("commodore.drawer.retryAt", { time: clockTime(retryWakeAt) })
          : commodoreT("commodore.retry.running"))
        : null;
  const localHandoff = useCommodoreBrowserHandoff(localCommodoreId);
  const browserHandoff = presentation ? presentation.handoff
    : localHandoff && { reason: localHandoff.reason, onOpen: () => { void openBrowserHandoffTab(localHandoff.spaceId, localHandoff.tabId, server); } };
  const effectivePersonDecision = hasPersonDecision || browserHandoff !== null;
  const counts = useCommodoreUnreadCounts();
  const roomCount = useTaskforceUnreadCount(taskforce);
  const count = useVisibleReplyCount(ownCommodoreId ? counts.get(ownCommodoreId) ?? 0 : roomCount);
  const unreadLabel = count ? taskforceT(locale)("taskforce.unreadCount", { count }) : null;
  // 읽자마자 접근성 이름을 갱신하고, 숫자만 사라지는 동안 마지막 값을 유지한다.
  const [lastCount, setLastCount] = useState(count);
  if (count && count !== lastCount) setLastCount(count);
  const computing = useCommodoreComputerUse(ownCommodoreId);
  const computerOperators = useCommodoreComputerOperators(ownCommodoreId);
  const rowTool = computing ? "computer" : browsing ? "browser" : null;
  const computerAppsText = computerOperators.flatMap((operator) => operator.apps).join(", ");
  const rowToolLabel = rowTool === "computer"
    ? (computerAppsText ? `${t("sidebar.row.use.computer")} · ${computerAppsText}` : t("sidebar.row.use.computer"))
    : rowTool === "browser" ? t("sidebar.row.use.browser") : null;
  const headerClassName = [
    "side-bar-theater-header",
    "side-bar-theater-header--split",
    rowTool ? "is-tool-using" : "",
    active ? "is-active" : "",
    selected ? "is-current" : "",
    "is-card",
    count && !effectivePersonDecision ? "has-unread" : "",
    menuTarget ? "is-menu-target" : "",
    dragging ? "side-bar-theater-header--dragging" : "",
    dropTarget ? "side-bar-theater-header--drop-target" : "",
  ].filter(Boolean).join(" ");
  const headerStyle = dragging ? ({ "--drag-dy": `${Math.round(dragOffsetY)}px` } as CSSProperties) : undefined;

  // Theater 동작(별칭·시스템 프롬프트·플러그인 항목·Theater 잊기)은 머리에서 연다 — 우클릭은 커서 자리에, 키(ContextMenu·
  // Shift+F10)와 터치·펜 길게 누르기는 머리 아래에. 두 배치(기존·대화 중심) 모두 같다.
  const longPress = useLongPress<HTMLDivElement>((header) => {
    onContextMenu(header.getBoundingClientRect(), activateRef.current);
  });

  const handleContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    // 별칭 입력 안의 우클릭은 입력의 것(붙여넣기 등)이다 — 브라우저 메뉴를 남기고, 사이드바 빈 자리 메뉴로도 번지지 않게 한다.
    if (event.target instanceof Element && event.target.closest(".side-bar-theater-alias-input")) {
      event.stopPropagation();
      return;
    }
    event.preventDefault();
    if (longPress.claimContextMenu(event)) return;
    onContextMenu(new DOMRect(event.clientX, event.clientY, 0, 0), activateRef.current);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    // Enter/Space는 버튼의 기본 동작이 onClick으로 흘려보낸다 — 여기서 다시 처리하면 두 번 발화한다.
    if (event.key === "F2" && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      event.preventDefault();
      onStartAliasEdit(theater.id);
      return;
    }
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    event.preventDefault();
    onContextMenu(event.currentTarget.getBoundingClientRect(), event.currentTarget, true);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    // 표식 안의 단추(자율 운영 끄기)와 별칭 입력에서 시작한 포인터는 드래그가 아니다. 활성화 버튼은
    // 행의 본문이므로 배제하지 않는다 — 배제하면 행을 잡아 옮길 수 없다.
    // 길게 누르기도 같은 자리만 받는다 — 단추 위 길게 누르기는 그 단추의 것이다.
    if (event.target instanceof Element && (event.target.closest(".side-bar-theater-mark button") || event.target.closest(".side-bar-theater-alias-input") || event.target.closest(".unified-machine-chip") || event.target.closest(".computer-use-stop-button"))) return;
    longPress.onPointerDown(event);
    onPointerDragStart(event, theater.id);
  };

  const handlePointerUp = () => {
    longPress.onPointerUp();
    if (dragging) suppressClickRef.current = true;
  };

  const popup = usePopupLayer();
  // 키보드로 목록을 탐색하거나 터치로 대화를 열면 입력창으로 이동하지 않는다.
  const resumeDraft = (event: MouseEvent<HTMLElement>, opener: HTMLElement | null) => {
    const click = event.nativeEvent;
    if (!localCommodoreId || !opener || event.detail !== 1 || !("pointerType" in click) || click.pointerType !== "mouse") return;
    const doc = opener.ownerDocument;
    requestAnimationFrame(() => {
      if (!doc.hasFocus() || doc.activeElement !== opener || popup?.getModalCount()) return;
      focusStageDraft(`commodore:${localCommodoreId}`);
    });
  };

  // 표식 단추는 자기 클릭을 끝까지 처리하고 버블을 멈춘다 — 활성 사령관 재선택은 캡처 단계에서 먼저 알린다.
  const markClickCapture = (event: MouseEvent<HTMLSpanElement>) => {
    const button = event.target instanceof Element ? event.target.closest("button") : null;
    if (button) {
      resumeDraft(event, button);
      onReselect?.();
      onMarkSelect?.();
    }
  };

  // 이름은 사령관의 대화를 연다.
  const select = (event: MouseEvent<HTMLElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    activateRef.current?.focus({ preventScroll: true });
    resumeDraft(event, activateRef.current);
    onOpenInbox(theater, activateRef.current);
  };
  const avatarAnchor = (tick: boolean) => (
    <span className="side-bar-theater-anchor is-avatar" aria-hidden="true">
      {/* 표식이 없을 때의 사령관 머리 — 사람에게 넘긴 항목이 남아 있으면 답하기 전까지 결정 얼굴로 선다(열람으로 지워지지 않는다). */}
      {editingAvatar && onFinishAvatarEdit ? (
        <AnchoredAvatarEditor key={avatarEditRequest} avatarKey={commodoreAvatarKey(theater.id)} role="commodore" state={effectivePersonDecision ? "decision" : "idle"}
          size={editingInMarkSlot ? 18 : 32} figure={editingInMarkSlot}
          onReturnFocus={() => activateRef.current?.focus({ preventScroll: true })} onDone={() => onFinishAvatarEdit(theater.id)} />
      ) : <KeyedAvatar avatarKey={commodoreAvatarKey(theater.id)} role="commodore" state={effectivePersonDecision ? "decision" : "idle"} size={32} label="" decorative />}
      {/* "여기 대기 중"은 Theater 하나의 사실이므로 정체성 표식이 진다. 전역 축 스위치에
          얹으면 어느 Theater인지가 지워진다. */}
      {tick && showStatusLiveTick ? <span className="side-bar-status-axis-live-tick" aria-hidden="true" /> : null}
    </span>
  );

  return (
    // 행 자체가 role="button"이면서 상태 정렬·새 Objective·액션 버튼을 품고 있어, 활성화
    // 대상이 둘로 갈리는 중첩 인터랙션이었다(버블된 Enter/Space를 손으로 걸러내던 자리가 그
    // 증거다). 활성화를 형제 버튼으로 꺼내면 행은 컨테이너가 되고 키보드 처리는 버튼이 맡는다.
    <div
      className={headerClassName}
      style={headerStyle}
      onContextMenu={handleContextMenu}
      onPointerDown={handlePointerDown}
      onPointerMove={longPress.onPointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={longPress.onPointerCancel}
    >
      {mark !== null ? (
        // 플러그인 표식은 활성화 버튼 밖에 선다 — 표식이 자기 단추(자율 운영 끄기)를 품을 수 있게. 단추가 아닌 자리를 누르면
        // 머리를 누른 것과 같다.
        <span
          className="side-bar-theater-anchor side-bar-theater-mark"
          onClickCapture={markClickCapture}
          onClick={(event) => { if (!(event.target instanceof Element && event.target.closest("button"))) select(event); }}
        >
          {mark}
          {showStatusLiveTick ? <span className="side-bar-status-axis-live-tick" aria-hidden="true" /> : null}
        </span>
      ) : null}
      {editingAlias ? (
        <>
          {mark === null ? avatarOverride ?? avatarAnchor(false) : null}
          <span className="side-bar-theater-text">
            <TheaterAliasInput clampAlias={clampAlias} name={taskforce ? theater.label : theater.commodore?.alias ?? ""} placeholder={theater.label}
              label={taskforce ? t("conversation.panel.renameAria", { title: theater.label }) : t("sidebar.theater.alias.inputAria", { theater: theater.label })} onDone={(alias, viaKey) => { keyFinishRef.current = viaKey; onFinishAliasEdit(theater.id, alias); }} />
            <span className="side-bar-theater-sub">{taskforce ? summaryText : summaryText ? `${theater.label} · ${summaryText}` : theater.label}</span>
          </span>
        </>
      ) : (
        <>
          {/* 전체 hit 단추와 이름·칩은 형제다. 이름 바로 옆의 머신 단추를 중첩 button으로 만들지 않는다. */}
          <button
            ref={activateRef}
            type="button"
            className="side-bar-theater-activate"
            aria-label={[displayName, rowToolLabel, retryLabel, unreadLabel].filter(Boolean).join(", ")}
            aria-haspopup="dialog"
            aria-disabled={unavailable || undefined}
            onClick={select}
            onKeyDown={handleKeyDown}
            aria-current={selected ? "true" : undefined}
            title={titleOverride ?? `${active ? t("sidebar.theater.openInbox", { theater: displayName }) : t("sidebar.theater.switchTo", { theater: displayName })} · ${t("sidebar.theater.actionsHint")}`}
          />
          {mark === null ? avatarOverride ?? avatarAnchor(true) : null}
          <span className="side-bar-theater-text">
            <span className="unified-row-line">
              <SidebarToolUseTitle
                text={live && !rowTool ? <>{displayName}<LiveSweep /></> : displayName}
                toolUsing={rowTool !== null}
                titleClassName={`side-bar-theater-name${live && !rowTool ? " is-live" : ""}`}
                waveKey={`theater:${theater.id}`}
                onMouseDown={(event) => { if (event.button === 0 && event.detail >= 2) event.preventDefault(); }}
                onClick={(event) => { if (event.detail <= 1) select(event); }}
                onDoubleClick={(event) => { event.stopPropagation(); onStartAliasEdit(theater.id); }}
              />
              {browserHandoff ? (
                <button
                  type="button"
                  className="side-bar-cluster-row-lead is-warn"
                  title={browserHandoff.reason}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    browserHandoff.onOpen();
                  }}
                >
                  {t("sidebar.row.browserNeedsYou")}
                </button>
              ) : null}
              {retryLabel ? <span className="side-bar-cluster-row-lead is-warn" style={{ marginLeft: "auto" }}>{retryLabel}</span> : null}
              {accessory}
              {lastCount > 0 ? <span className="side-bar-reply-count" aria-hidden="true">{lastCount}</span> : null}
            </span>
            {summaryText !== null ? <span className="side-bar-theater-sub">{summaryText}</span> : null}
          </span>
          {computerOperators.length > 0 ? (
            <span className="side-bar-theater-computer-stops">
              {computerOperators.map((operator) => {
                const appsText = operator.apps.join(", ");
                const target = appsText ? `${displayName} · ${appsText}` : displayName;
                return <ComputerUseStopButton key={operator.id} operatorId={operator.id} target={target} {...(computerOperators.length > 1 && appsText ? { prefix: appsText } : {})} />;
              })}
            </span>
          ) : null}
        </>
      )}
    </div>
  );
}

/**
 * 머리 자리의 이름 입력 — 사령관은 별칭을, 태스크포스는 이름을 고친다. Enter 는 저장, Esc 나 다른 곳을 누르면 취소, 비우고 저장하면 해제(`null`)다. 바뀐 것이 없으면 저장하지 않는다.
 * IME 조합 중의 Enter·Esc 는 조합의 것이라 편집을 끝내지 않는다.
 */
function TheaterAliasInput({ name, placeholder, label, clampAlias, onDone }: { readonly clampAlias: (value: string) => string; readonly name: string; readonly placeholder: string; readonly label: string; readonly onDone: (alias: string | null | undefined, viaKey: boolean) => void }) {
  const [value, setValue] = useState(name);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const composingRef = useRef(false);
  const doneRef = useRef(false);
  useLayoutEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, []);
  const finish = (alias: string | null | undefined, viaKey: boolean) => {
    if (doneRef.current) return;
    doneRef.current = true;
    onDone(alias, viaKey);
  };
  const commit = () => {
    const next = clampAlias(value).trim();
    finish(next === name ? undefined : next.length > 0 ? next : null, true);
  };
  return (
    <input
      ref={inputRef}
      className="side-bar-theater-alias-input"
      type="text"
      value={value}
      placeholder={placeholder}
      aria-label={label}
      onChange={(event) => setValue(composingRef.current ? event.target.value : clampAlias(event.target.value))}
      onCompositionStart={() => { composingRef.current = true; }}
      onCompositionEnd={(event) => { composingRef.current = false; setValue(clampAlias(event.currentTarget.value)); }}
      onKeyDown={(event) => {
        if (composingRef.current || event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          finish(undefined, true);
        }
      }}
      onBlur={() => finish(undefined, false)}
    />
  );
}
