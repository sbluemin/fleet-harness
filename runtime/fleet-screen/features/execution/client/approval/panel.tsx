import { SwarmGlyph } from "../../../objectives/client/swarm-glyph.js";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";

import { SidebarCountBadge } from "../../../../core/client/src/chrome/sidebar-count-badge.js";
import { useT } from "../../../../core/client/src/i18n/index.js";
import { MachineChip } from "../../../../core/client/src/chrome/components/machine-chip.js";
import type { FleetRow } from "../../../../core/client/src/integration/fleet-read.js";
import { getServerConsoleState, subscribeServerConsoleState } from "../../../../core/client/src/integration/store.js";
import type { ObjectiveRecord } from "../../../../core/client/src/integration/types.js";
import { MachineScope, useMachine } from "../../../../core/client/src/runtime/machine-scope.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { loadCommodore, useCommodore } from "../../../commodore/client/commodore-state.js";
import { useCommodoreList } from "../../../commodore/client/commodore-list.js";

import { getConsoleAreaRect, getConsoleAreaWidth, getFixedOrigin } from "@fleet-console/ui/console-area";
import {
  PopupPortal,
  getOwnerWindow,
  usePopupDismiss,
  usePopupFocus,
  usePopupLayer,
  usePopupLayerId,
} from "@fleet-console/ui/popup-layer";

import "./approval.css";
import { ApprovalDecisionCard, useDecisionArrival, useDeciderName } from "./decision-card.js";
import { fleetApprovals, fleetHandoffs, usePersonDecisions, type PersonDecision } from "./decisions.js";
import { ApprovalActions, ApprovalBrowserHandoffCard, ApprovalCardFrame, ApprovalComputerCard, ApprovalDiff, DescriptionGlyph, HOLD_SECONDS, LOW_SECONDS, LifeRing, announceText, approvalSecondsLeft, formatApprovalTime, toastText, useApprovalAnswer } from "./cards.js";
import { approvalAnnounce, approvalArrival, approvalOpen, approvalToasts, closeApprovalList, installApprovals, openApprovalList, subscribeApprovals, toggleApprovalList, type ApprovalItem } from "./store.js";

const PEEK_DURATION_MS = 5500;

type ApprovalRow = FleetRow<ApprovalItem>;
const isTimedComputer = ({ item }: ApprovalRow): boolean => item.type === "computer.use" && item.expiresAt !== undefined;
const bySoonest = (a: ApprovalRow, b: ApprovalRow): number => a.item.expiresAt! - b.item.expiresAt!;

/** 그 요청이 가리키는 목표. 요청이 온 머신에서 찾는다. */
function useRequestObjective(row: ApprovalRow | undefined | null): ObjectiveRecord | undefined {
  const server: ServerStore | null = row?.server ?? null;
  const objectiveId = text(row?.item.payload.objectiveId);
  const on = useCallback((listener: () => void) => subscribeServerConsoleState(server, listener), [server]);
  const read = () => objectiveId ? getServerConsoleState(server).objectiveRecords.find((record) => record.id === objectiveId) : undefined;
  return useSyncExternalStore(on, read, read);
}

/**
 * 좌측 사이드바 최상단(목표 버튼 위)의 승인 진입점. 어느 대화를 열었든 함대의 모든 머신을 센다.
 * 평상시(0건)에는 목표 행과 같은 36px 중립 행으로 조용히 서고,
 * 대기·긴급 요청이 생기면 상태 색·요약·카운트다운 바로 승격된다. 새 요청이 와도 초점을 가져가지 않는다.
 */
export function ApprovalSidebarEntry({ compact }: { readonly compact: boolean }) {
  const t = useT();
  const open = useSyncExternalStore(subscribeApprovals, approvalOpen, approvalOpen);
  const items = fleetApprovals.use();
  const handoffs = fleetHandoffs.use();
  const decisions = usePersonDecisions();
  const pending = items.length + handoffs.length + decisions.items.length;
  const hasTimed = items.some(({ item }) => item.expiresAt !== undefined) || handoffs.some(({ item }) => item.expiresAt !== undefined);
  const clock = useClock(hasTimed);
  // 승인 패널이 열려 있으면 펼쳐진 브라우저 핸드오프 카드와 중복되는 사이드바 카운트다운만 접고,
  // 건수 배지와 다른 요청(컴퓨터 사용·설명 변경)의 경고는 유지한다. 닫으면 즉시 복원한다.
  const collapsedBrowserCountdown = open && handoffs.length > 0;
  const urgentRow = items.filter(isTimedComputer).sort(bySoonest)[0];
  const urgentComputer = urgentRow?.item;
  const urgentObjective = useRequestObjective(urgentRow);
  const allUrgentHandoff = handoffs.map(({ item }) => item).sort((a, b) => (a.expiresAt ?? Number.POSITIVE_INFINITY) - (b.expiresAt ?? Number.POSITIVE_INFINITY))[0];
  const urgentHandoff = collapsedBrowserCountdown ? undefined : allUrgentHandoff;
  const pickBrowserUrgent =
    urgentHandoff !== undefined
    && (urgentComputer === undefined
      || (urgentHandoff.expiresAt ?? Number.POSITIVE_INFINITY) <= (urgentComputer.expiresAt ?? Number.POSITIVE_INFINITY));
  const urgent = pickBrowserUrgent ? undefined : urgentComputer;
  const hasUrgent = pickBrowserUrgent || urgent !== undefined;
  const urgentExpiresAt = pickBrowserUrgent ? urgentHandoff?.expiresAt : urgent?.expiresAt;
  const left = urgentExpiresAt !== undefined ? approvalSecondsLeft(urgentExpiresAt, clock) : undefined;
  const hiddenHandoffLeft = collapsedBrowserCountdown && allUrgentHandoff?.expiresAt !== undefined
    ? approvalSecondsLeft(allUrgentHandoff.expiresAt, clock)
    : undefined;
  const low = (left !== undefined && left <= LOW_SECONDS) || (hiddenHandoffLeft !== undefined && hiddenHandoffLeft <= LOW_SECONDS);
  const portion = left !== undefined ? Math.max(0, Math.min(1, left / HOLD_SECONDS)) : 1;
  const arrive = useArrivalSwing(items.length + decisions.items.length, useDecisionArrival(decisions).count);

  const tooltip = pending === 0
    ? t("approval.capsuleAriaEmpty")
    : left !== undefined
      ? t("approval.capsuleAriaUrgent", { count: String(pending), time: formatApprovalTime(left) })
      : t("approval.capsuleAriaCount", { count: String(pending) });

  const ariaLabel = pickBrowserUrgent
    ? left === undefined
      ? t("approval.capsuleAriaBrowser", { count: String(pending) })
      : t("approval.capsuleAriaBrowserTimed", { count: String(pending), time: formatApprovalTime(left) })
    : tooltip;

  const className = [
    "approval-entry",
    compact ? "is-compact" : "is-expanded",
    pending === 0 ? "is-idle" : hasUrgent ? "is-urgent" : "is-waiting",
    low ? "is-low" : "",
    arrive ? "is-arrive" : "",
    open ? "is-active" : "",
  ].filter(Boolean).join(" ");

  if (compact) {
    return (
      <button
        type="button"
        className={className}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={ariaLabel}
        title={tooltip}
        onClick={(event) => { event.currentTarget.focus({ preventScroll: true }); toggleApprovalList(); }}
      >
        {hasUrgent && left !== undefined ? (
          <svg className="approval-compact-ring" viewBox="0 0 40 38" aria-hidden="true">
            <rect
              className="approval-compact-ring-arc"
              x="1.5"
              y="1.5"
              width="37"
              height="35"
              rx="8.5"
              fill="none"
              strokeWidth="2"
              pathLength="1"
              strokeDasharray="1"
              strokeDashoffset={1 - portion}
            />
          </svg>
        ) : null}
        <ShieldCheckGlyph />
        <SidebarCountBadge count={pending} compact tone={low ? "danger" : "warn"} className="approval-compact-count" />
      </button>
    );
  }

  let summary = "";
  if (pickBrowserUrgent && urgentHandoff) {
    const label = urgentHandoff.actor || urgentHandoff.spaceLabel || urgentHandoff.tabTitle;
    const base = label
      ? t("approval.sidebarUrgentBrowserWithTitle", { title: label })
      : t("approval.capsuleUrgentBrowser");
    summary = pending > 1 ? t("approval.sidebarMore", { first: base, count: String(pending - 1) }) : base;
  } else if (urgent && left !== undefined) {
    const objectiveTitle = urgentObjective?.title;
    const base = objectiveTitle ? t("approval.sidebarUrgentWithTitle", { title: objectiveTitle }) : t("approval.capsuleUrgent");
    summary = pending > 1 ? t("approval.sidebarMore", { first: base, count: String(pending - 1) }) : base;
  } else if (pending > 0) {
    summary = decisions.items.some((item) => item.kind === "ask" || "objective" in item)
      ? t("approval.turnSummary", { count: String(pending) })
      : t("approval.headCount", { count: String(pending) });
  }

  return (
    <button
      type="button"
      className={className}
      aria-expanded={open}
      aria-haspopup="dialog"
      aria-label={ariaLabel}
      title={tooltip}
      onClick={(event) => { event.currentTarget.focus({ preventScroll: true }); toggleApprovalList(); }}
    >
      <span className="approval-entry-main">
        <span className="approval-entry-icon" aria-hidden="true"><ShieldCheckGlyph /></span>
        <span className="approval-entry-label">{t("approval.title")}</span>
        <SidebarCountBadge count={pending} tone={low ? "danger" : "warn"} className="approval-count" />
      </span>
      {hasUrgent && left !== undefined ? (
        <>
          <span className="approval-entry-sub">
            <span className="approval-entry-summary">{summary}</span>
            <span className="approval-entry-timer"><LifeRing seconds={left} /><span className="num">{formatApprovalTime(left)}</span></span>
          </span>
          <span className="approval-entry-track" aria-hidden="true">
            <span className="approval-entry-bar" style={{ width: `${(portion * 100).toFixed(1)}%` }} />
          </span>
        </>
      ) : (collapsedBrowserCountdown ? items.length + decisions.items.length > 0 : pending > 0) ? (
        <span className="approval-entry-sub">
          <span className="approval-entry-summary">{summary}</span>
          <span className="approval-entry-status">{t("approval.sidebarNeedsReview")}</span>
        </span>
      ) : null}
    </button>
  );
}

/** 목록·도착 피크·알림·낭독. 앱이 살아있는 동안 한 번 붙는다. */
export function ApprovalHost({ suppressPassivePopups = false }: { readonly suppressPassivePopups?: boolean } = {}) {
  const t = useT();
  const open = useSyncExternalStore(subscribeApprovals, approvalOpen, approvalOpen);
  const toasts = useSyncExternalStore(subscribeApprovals, approvalToasts, approvalToasts);
  const announce = useSyncExternalStore(subscribeApprovals, approvalAnnounce, approvalAnnounce);
  const nameOfDecider = useDeciderName();
  const arrived = useDecisionArrival(usePersonDecisions()).row;
  useEffect(() => installApprovals(), []);
  const live = announce.startsWith("notice:") ? "" : announce ? announceText(t, announce) : "";
  const toastLive = toasts.map((toast) => toastText(t, toast)).join(" ");
  return (
    <>
      <div className="approval-live" aria-live="polite">{live || toastLive}</div>
      <div className="approval-live" aria-live="polite">{arrived ? t("approval.announce.decision", { name: nameOfDecider(arrived) }) : ""}</div>
      {open ? <ApprovalList /> : null}
      {suppressPassivePopups ? null : <ApprovalPeekChip />}
      <PopupPortal open={!suppressPassivePopups && toasts.length > 0} mode="passive">
        <div className="approval-toasts" role="status">{toasts.map((toast) => <p key={toast.key}>{toastText(t, toast)}</p>)}</div>
      </PopupPortal>
    </>
  );
}

/**
 * 데스크톱에서 새 긴급(컴퓨터 사용) 요청이 도착했을 때 시선 사각지대를 메우는 비침습 피크 칩.
 * 초점을 빼앗지 않고 5.5초 뒤 자동으로 물러나며, 420px 이하 좁은 폭에서는 뜨지 않는다.
 */
function ApprovalPeekChip() {
  const t = useT();
  const popupLayer = usePopupLayer();
  const open = useSyncExternalStore(subscribeApprovals, approvalOpen, approvalOpen);
  const items = fleetApprovals.use();
  const arrival = useSyncExternalStore(subscribeApprovals, approvalArrival, approvalArrival);
  const seenArrival = useRef<number | null>(null);
  const seenUrgentIds = useRef<ReadonlySet<string>>(new Set());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [peekId, setPeekId] = useState<string | null>(null);

  useEffect(() => {
    const urgentIds = new Set(items.filter(isTimedComputer).map(({ item }) => item.id));
    if (seenArrival.current === null) {
      seenArrival.current = arrival;
      seenUrgentIds.current = urgentIds;
      return;
    }
    if (arrival !== seenArrival.current) {
      seenArrival.current = arrival;
      const freshUrgent = items.find((row) => isTimedComputer(row) && !seenUrgentIds.current.has(row.item.id));
      const screenDoc = popupLayer?.screenDocument ?? (typeof document !== "undefined" ? document : null);
      const screenWin = screenDoc?.defaultView ?? null;
      const areaWidth = getConsoleAreaWidth(screenWin);
      const isNarrow = areaWidth > 0 && areaWidth <= NARROW_LAYOUT_MAX_WIDTH_PX;
      if (freshUrgent && !open && !isNarrow && visibleApprovalEntry(screenDoc) !== null) {
        setPeekId(freshUrgent.item.id);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setPeekId(null), PEEK_DURATION_MS);
      }
    }
    seenUrgentIds.current = urgentIds;
  }, [arrival, items, open, popupLayer]);

  useEffect(() => {
    if (open) {
      clearTimeout(timer.current);
      setPeekId(null);
    }
  }, [open]);

  useEffect(() => () => clearTimeout(timer.current), []);

  const peek = peekId ? items.find((row) => row.item.id === peekId && isTimedComputer(row)) ?? null : null;
  const peekItem = peek?.item ?? null;
  const objective = useRequestObjective(peek);
  const clock = useClock(peekItem !== null);
  if (!peekItem || open) return null;

  const left = approvalSecondsLeft(peekItem.expiresAt, clock) ?? 0;
  const low = left <= LOW_SECONDS;

  return (
    <PopupPortal open mode="passive" interactive>
      <div className={`approval-peek${low ? " is-low" : ""}`} role="status">
        <span className="approval-peek-dot" aria-hidden="true" />
        <span className="approval-peek-copy">
          <strong>{t("approval.peekUrgent")}</strong>
          {objective?.title ? <span className="approval-peek-title"> · <SwarmGlyph mode={objective.executionMode} />{objective.title}</span> : null}
        </span>
        <MachineChip server={peek!.server} />
        <span className="approval-peek-time num">{formatApprovalTime(left)}</span>
        <button
          type="button"
          className="approval-peek-open"
          onClick={() => {
            clearTimeout(timer.current);
            setPeekId(null);
            visibleApprovalEntry(popupLayer?.screenDocument)?.focus({ preventScroll: true });
            openApprovalList();
          }}
        >
          {t("approval.peekOpen")}
        </button>
        <button
          type="button"
          className="approval-peek-close"
          aria-label={t("approval.peekDismiss")}
          onClick={() => {
            clearTimeout(timer.current);
            setPeekId(null);
          }}
        >
          ✕
        </button>
      </div>
    </PopupPortal>
  );
}

function firstRequest(panel: HTMLElement): HTMLElement | null {
  return panel.querySelector<HTMLElement>(".approval-stack button:enabled")
    ?? panel.querySelector<HTMLElement>(".approval-close");
}

function ApprovalList() {
  const t = useT();
  const layerId = usePopupLayerId();
  const items = fleetApprovals.use();
  const handoffs = fleetHandoffs.use();
  const decisions = usePersonDecisions().items;
  const totalCount = items.length + handoffs.length + decisions.length;
  const now = useClock(items.some(({ item }) => item.expiresAt !== undefined) || handoffs.some(({ item }) => item.expiresAt !== undefined));
  const urgent = items.filter(isTimedComputer).sort(bySoonest);
  const waiting = waitingRows(items, decisions);
  const counts = { criteria: 0, review: 0, followup: 0, ask: 0, other: items.length + handoffs.length };
  for (const { kind } of decisions) {
    if (kind === "ask") counts.ask++;
    else if (kind === "criteria" || kind === "review" || kind === "followup") counts[kind]++;
    else counts.other++;
  }
  const summary = (["criteria", "review", "followup", "ask", "other"] as const)
    .filter((kind) => counts[kind] > 0)
    .map((kind) => `${t(`approval.turn.${kind}`)} ${counts[kind]}`).join(" · ");

  // 직접 접은 상태(null)는 유지한다. 펼친 결정이 사라지면 남은 것 중 가장 오래 기다린 결정을 연다.
  const [chosen, setChosen] = useState<string | null>();
  const openKey = chosen === null || decisions.some((item) => item.key === chosen) ? chosen : decisions[0]?.key;
  const panelRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (chosen === openKey) return;
    const panel = panelRef.current;
    if (chosen && panel) {
      const next = panel.querySelector<HTMLElement>(".approval-fold[aria-expanded=true]") ?? firstRequest(panel);
      if (panel.ownerDocument.activeElement === panel.ownerDocument.body) next?.focus();
      else if (openKey) next?.scrollIntoView?.({ block: "nearest" });
    }
    setChosen(openKey);
  }, [chosen, openKey]);
  const nibRef = useRef<HTMLSpanElement>(null);
  useAnchoredApprovalSurface(panelRef, nibRef);
  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: panelRef,
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    onDismiss: () => closeApprovalList(),
  });
  // 머리의 닫기보다 첫 요청을 먼저 읽는다. 하위 창이 열리면 그 층이 Tab과 Escape를 맡는다.
  const initialFocusRef = useRef<HTMLElement | null>(null);
  const attachPanel = useCallback((panel: HTMLDivElement | null) => {
    panelRef.current = panel;
    initialFocusRef.current = panel && firstRequest(panel);
  }, []);
  usePopupFocus({ open: true, layerId, containerRef: panelRef, initialFocusRef, trapTab: true });
  return (
    <PopupPortal open layerId={layerId} mode="modal">
      <div ref={attachPanel} className="approval-surface" role="dialog" aria-modal="true" aria-labelledby="approval-surface-title">
        <span ref={nibRef} className="approval-nib" aria-hidden="true" />
        <header className="approval-surface-head">
          <h2 id="approval-surface-title">{t("approval.title")}</h2>
          {totalCount > 0 ? <p className="approval-surface-sub">{summary}</p> : null}
          <button type="button" className="approval-close" aria-label={t("approval.close")} onClick={() => closeApprovalList()}>✕</button>
        </header>
        <div className="approval-surface-scroll">
          {urgent.length === 0 && handoffs.length === 0 && waiting.length === 0 ? <div className="approval-empty"><strong>{t("approval.empty")}</strong><p>{t("approval.emptyMore")}</p></div> : null}
          {urgent.length > 0 || handoffs.length > 0 ? (
            <section>
              <h3 className="approval-group">{t("approval.now")}<span>{t("approval.nowNote")}</span></h3>
              <div className="approval-stack">
                {handoffs.map(({ server, item }) => (
                  <MachineScope key={`browser:${item.spaceId}`} machine={server}>
                    <ApprovalBrowserHandoffCard handoff={item} now={now} onOpenTab={() => closeApprovalList()} />
                  </MachineScope>
                ))}
                {urgent.map(({ server, item }) => <MachineScope key={item.id} machine={server}><ApprovalCard item={item} now={now} /></MachineScope>)}
              </div>
            </section>
          ) : null}
          {waiting.length > 0 ? (
            <section>
              <div className="approval-stack">{waiting.map((row) => "key" in row
                ? <ApprovalDecisionCard key={row.key} decision={row} open={openKey === row.key} onToggle={() => setChosen(openKey === row.key ? null : row.key)} />
                : <MachineScope key={row.item.id} machine={row.server}><ApprovalCard item={row.item} /></MachineScope>)}</div>
            </section>
          ) : null}
        </div>
      </div>
    </PopupPortal>
  );
}

/** 기한 없는 승인 요청과 사람을 기다리는 결정을 기다린 순서로 한 줄에 잇는다. */
function waitingRows(items: readonly ApprovalRow[], decisions: readonly PersonDecision[]): readonly (ApprovalRow | PersonDecision)[] {
  const at = (row: ApprovalRow | PersonDecision): number => "key" in row ? row.at : row.item.createdAt;
  return [...items.filter(({ item }) => item.type !== "computer.use"), ...decisions].sort((a, b) => at(a) - at(b));
}

/**
 * 승인 팝오버의 요청 한 건 카드. 가장 가까운 `MachineScope`의 머신으로 답한다. 다른 표면도 같은 카드를 그대로 재사용한다.
 * `actions`는 거절·승인 앞에 놓이는 선택 슬롯이며, 비우면 팝오버 카드와 DOM이 같다.
 * `now`를 넘기지 않으면 시한이 있는 요청만 카드가 스스로 1초 시계를 돈다.
 */
export function ApprovalCard({ item, now, actions, onAnswered }: {
  readonly item: ApprovalItem;
  readonly now?: number;
  readonly actions?: ReactNode;
  readonly onAnswered?: () => void;
}) {
  const clock = useClock(now === undefined && item.type === "computer.use" && item.expiresAt !== undefined);
  if (item.type === "computer.use") return <ComputerRow item={item} now={now ?? clock} actions={actions} onAnswered={onAnswered} />;
  return <DescriptionRow item={item} actions={actions} onAnswered={onAnswered} />;
}

function ComputerRow({ item, now, actions, onAnswered }: { readonly item: ApprovalItem; readonly now: number; readonly actions?: ReactNode; readonly onAnswered?: () => void }) {
  const objectiveId = text(item.payload.objectiveId);
  if (item.expiresAt === undefined || !objectiveId) return null;
  return <ApprovalComputerCard id={item.id} objectiveId={objectiveId} expiresAt={item.expiresAt} now={now} actions={actions} onAnswered={onAnswered} />;
}

function DescriptionRow({ item, actions, onAnswered }: { readonly item: ApprovalItem; readonly actions?: ReactNode; readonly onAnswered?: () => void }) {
  const t = useT();
  const targetId = text(item.payload.targetId);
  const proposed = text(item.payload.text);
  const commodore = useCommodore(targetId);
  const names = useCommodoreList();
  const server = useMachine();
  useEffect(() => { if (targetId) void loadCommodore(targetId, false, server); }, [server, targetId]);
  const current = commodore.view?.state.description.text ?? "";
  const { pending, error, answer } = useApprovalAnswer(item.id, onAnswered);
  return (
    <ApprovalCardFrame
      titleId={`approval-desc-${item.id}`}
      glyph={<DescriptionGlyph />}
      title={t("approval.descTitle")}
      from={nameOf(t, names, text(item.payload.proposerId), targetId)}
      replaced={item.payload.replaced === true}
    >
      <ApprovalDiff now={current} after={proposed} nowLabel={t("approval.nowLabel")} afterLabel={t("approval.afterLabel")} none={t("approval.none")} />
      <ApprovalActions pending={pending} error={error} primary secondaryLabel={t("approval.reject")} primaryLabel={t("approval.approve")} onSecondary={answer("reject")} onPrimary={answer("approve")} extra={actions} />
    </ApprovalCardFrame>
  );
}

function commodoreName(rows: readonly { readonly commodoreId: string; readonly alias?: string; readonly label: string }[], id: string): string {
  return rows.find((row) => row.commodoreId === id)?.alias || rows.find((row) => row.commodoreId === id)?.label || (id ? id.slice(0, 8) : "");
}

function nameOf(t: (key: "approval.proposerTo" | "approval.targetCommodore", values?: { readonly from?: string; readonly to?: string; readonly name?: string }) => string, rows: readonly { readonly commodoreId: string; readonly alias?: string; readonly label: string }[], proposerId: string, targetId: string): string {
  return t("approval.proposerTo", { from: commodoreName(rows, proposerId), to: t("approval.targetCommodore", { name: commodoreName(rows, targetId) }) });
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

const ANCHOR_EDGE = 8;
const SIDE_ANCHOR_GAP = 10;
const NIB = 10;
const NIB_MIN_INSET = 14;
const NARROW_LAYOUT_MAX_WIDTH_PX = 420;

/**
 * 보이는 `.approval-entry` 중 Console 영역과 가장 많이 겹치는 버튼.
 * 마운트된 버튼이 없으면 null — 패널은 스타일시트의 fixed 위치로 남는다.
 */
function visibleApprovalEntry(screenDoc: Document | null = typeof document !== "undefined" ? document : null): HTMLElement | null {
  if (!screenDoc) return null;
  const area = getConsoleAreaRect(screenDoc.defaultView);
  const nodes = screenDoc.querySelectorAll<HTMLElement>(".approval-entry");
  let best: HTMLElement | null = null;
  let bestArea = 0;
  for (const node of nodes) {
    if (node.closest("[inert]")) continue;
    const box = node.getBoundingClientRect();
    const width = Math.min(box.right, area.right) - Math.max(box.left, area.left);
    const height = Math.min(box.bottom, area.bottom) - Math.max(box.top, area.top);
    const overlap = Math.max(0, width) * Math.max(0, height);
    if (overlap > bestArea) {
      best = node;
      bestArea = overlap;
    }
  }
  return best;
}

function clearAnchor(panel: HTMLElement, nib: HTMLElement): void {
  panel.classList.remove("is-anchored", "is-side");
  panel.style.top = "";
  panel.style.right = "";
  panel.style.left = "";
  nib.style.top = "";
}

/**
 * 좌측 사이드바의 승인 진입점 오른쪽 바깥에 팝오버를 붙인다.
 * Console 영역이 좁아 오른쪽이 모자라면 영역 안쪽으로 밀고, 겹칠 때는 꼬리를 숨긴다.
 * 사이드바 폭 전환과 Console 영역 크기 변화는 열린 동안 매 프레임 다시 읽는다.
 * 420px 이하 좁은 폭에서는 손대지 않는다.
 */
function useAnchoredApprovalSurface(panelRef: RefObject<HTMLDivElement | null>, nibRef: RefObject<HTMLSpanElement | null>): void {
  const popupLayer = usePopupLayer();
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const nib = nibRef.current;
    if (!panel || !nib) return;
    const screenDoc = popupLayer?.screenDocument ?? panel.ownerDocument;
    const win = getOwnerWindow(panel) ?? screenDoc.defaultView;
    if (!win) return;
    let frame = 0;
    const place = (): void => {
      frame = win.requestAnimationFrame(place);
      const area = getConsoleAreaRect(win);
      const isNarrow = area.width > 0 && area.width <= NARROW_LAYOUT_MAX_WIDTH_PX;
      const anchor = isNarrow ? null : visibleApprovalEntry(screenDoc);
      if (!anchor) {
        if (panel.classList.contains("is-anchored") || panel.style.top !== "" || panel.style.left !== "") clearAnchor(panel, nib);
        return;
      }
      const origin = getFixedOrigin(panel);
      const box = anchor.getBoundingClientRect();
      const sideBar = anchor.closest<HTMLElement>(".objective-records-side-bar");
      const sideRight = sideBar ? sideBar.getBoundingClientRect().right : box.right;
      const width = panel.offsetWidth;
      const height = panel.offsetHeight;
      const minLeft = area.left + ANCHOR_EDGE;
      const maxLeft = Math.max(minLeft, area.right - width - ANCHOR_EDGE);
      const winLeft = Math.min(Math.max(minLeft, sideRight + SIDE_ANCHOR_GAP), maxLeft);
      const minTop = area.top + ANCHOR_EDGE;
      const maxTop = Math.max(minTop, area.bottom - height - ANCHOR_EDGE);
      const winTop = Math.min(Math.max(minTop, box.top - 4), maxTop);
      const sideAttached = winLeft >= box.right - 2;
      const nibMax = Math.max(NIB_MIN_INSET, height - NIB_MIN_INSET - NIB);
      const nibTop = Math.min(Math.max(NIB_MIN_INSET, box.top + box.height / 2 - winTop - NIB / 2), nibMax);
      const topText = `${winTop - origin.y}px`;
      const leftText = `${winLeft - origin.x}px`;
      const nibText = `${nibTop}px`;
      if (panel.style.top !== topText) panel.style.top = topText;
      if (panel.style.left !== leftText) panel.style.left = leftText;
      if (panel.style.right !== "auto") panel.style.right = "auto";
      if (!panel.classList.contains("is-anchored")) panel.classList.add("is-anchored");
      panel.classList.toggle("is-side", sideAttached);
      if (nib.style.top !== nibText) nib.style.top = nibText;
    };
    place();
    return () => {
      win.cancelAnimationFrame(frame);
    };
  }, [nibRef, panelRef, popupLayer]);
}

/**
 * `approvalArrival`(과 새로 넘어온 결정 수)이 마운트 이후 늘었을 때만 0.9초 흔들림.
 * 스토어가 첫 스냅숏은 도착으로 세지 않으므로, 로드 때 이미 있던 요청은 흔들지 않는다.
 * 대기가 0이면 바로 끈다. 진행 중 타이머는 도착이 아닐 때 끊지 않는다.
 */
function useArrivalSwing(pending: number, decisionArrival: number): boolean {
  const arrival = useSyncExternalStore(subscribeApprovals, approvalArrival, approvalArrival) + decisionArrival;
  const seen = useRef<number | null>(null);
  const timer = useRef(0);
  const [swing, setSwing] = useState(false);
  useEffect(() => {
    if (pending === 0) {
      window.clearTimeout(timer.current);
      setSwing(false);
      seen.current = arrival;
      return;
    }
    if (seen.current === null) {
      seen.current = arrival;
      return;
    }
    if (arrival === seen.current) return;
    seen.current = arrival;
    setSwing(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setSwing(false), 900);
  }, [arrival, pending]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return swing && pending > 0;
}

function useClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

function ShieldCheckGlyph() {
  return (
    <svg className="approval-shield" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 1.8 13 3.9v3.8c0 3.2-2.1 5.6-5 6.6-2.9-1-5-3.4-5-6.6V3.9L8 1.8Z" />
      <path d="m5.8 8.2 1.6 1.6 3-3.2" />
    </svg>
  );
}
