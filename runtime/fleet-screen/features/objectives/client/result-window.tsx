import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from "react";
import type { ConsoleLocale } from "@fleet-console/i18n";
import { getConsoleAreaPopupRoot, getConsoleAreaRect, getFixedOrigin, subscribeConsoleAreaResize } from "@fleet-console/ui/console-area";
import { PopupPortal, usePopupDismiss, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import { MenuCheckGlyph, ChevronGlyph, useChromeHeightProperty, useSelect, usePointerDrag, type SelectOption } from "@fleet-console/ui/react";
import { focusFloatingWindow, useFloatingWindowZ } from "@fleet-console/ui/store";
import { pushBackLayer } from "../../../core/client/src/chrome/mobile/mobile-back.js";
import { pushOverlayHistory, releaseOverlayHistory } from "../../../core/client/src/chrome/mobile/mobile-overlay-history.js";
import { useOptionalActiveServerStore, useOptionalScreenStorage } from "../../../core/client/src/runtime/screen-context.js";
import type { SubscribableKeyValueStore } from "../../../core/client/src/runtime/screen-storage.js";
import { getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { registerConnectionSwitchReset } from "../../../core/client/src/runtime/store-classification.js";
import { missionTitle, type MissionRecord, type Objective, type ObjectiveResult } from "@fleet-console/protocol/features/objectives/shared/types";
import type { SharedFolderEntry } from "@fleet-console/protocol/features/objectives/shared/shared-folder";
import { getT } from "./i18n/index.js";
import { findAnyObjective, subscribeObjectiveOrFinished } from "./objectives-state.js";
import { absolute, bytesLabel, EvidenceTextContent, groupSharedFolderEntries, PrRow, safeExternalResultUrl, SharedFileTextContent, sharedFolderPreviewable, useNow } from "./result-content.js";
import { LinkText } from "./link-text.js";
import { useSharedFolder } from "./shared-folder-count.js";
import { attachmentFileUrl, resultFileUrl, sharedFileUrl } from "./file-urls.js";
import "./result-window.css";

function resolveObjectiveMediaUrl(path: string, serverStore: ServerStore | null): string {
  return (serverStore ?? getActiveServer())?.mediaUrl(path) ?? path;
}

// 레일·탭의 수명 밖에 둔다. 선택한 목표가 아니라 창을 연 목표의 현재 보드를 계속 읽는다.
// `shared` 가 있으면 증거 대신 그 목표 공유 폴더 목록을 같은 창에 읽기 전용으로 보인다.
// `attachmentId` 가 있으면 브리핑 첨부 하나를 같은 창에 보인다. 셋 중 하나만 서며, 나중에 연 것이 창을 차지한다.
type Selection = { readonly objectiveId: string; readonly resultId: string | null; readonly opener: HTMLElement | null; readonly shared?: { readonly entries: readonly SharedFolderEntry[]; readonly path: string }; readonly attachmentId?: string | null };
let selection: Selection | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const snapshot = () => selection;
const RESULT_WINDOW_ID = "objectives-result";
function updateSelection(next: Selection | null) {
  selection = next;
  // 나중에 손댄 창이 위다 — 결과물을 고르면 지휘관 창보다 앞으로 온다.
  if (next !== null) focusFloatingWindow(RESULT_WINDOW_ID);
  for (const listener of listeners) listener();
}
const RECT_KEY = "fleet.objectives.result-window.rect";

export function openResultWindow(objectiveId: string, resultId: string = "", opener: HTMLElement | null = null): void {
  updateSelection({ objectiveId, resultId: resultId || null, opener });
}
export function openSharedFolderWindow(objectiveId: string, entries: readonly SharedFolderEntry[], path: string, opener: HTMLElement | null = null): void {
  updateSelection({ objectiveId, resultId: null, opener, shared: { entries, path } });
}
export function openAttachmentWindow(objectiveId: string, attachmentId: string, opener: HTMLElement | null = null): void {
  updateSelection({ objectiveId, resultId: null, opener, attachmentId });
}
export function resetResultWindow(): void { updateSelection(null); }

registerConnectionSwitchReset("objectives:result-window", resetResultWindow);

function visibleComposer(): HTMLTextAreaElement | undefined {
  return [...document.querySelectorAll<HTMLTextAreaElement>(".agent-chat-composer-input, .group-composer-input, .fc-composer-input")]
    .find((node) => !node.disabled && node.getClientRects().length > 0 && !node.closest("[hidden], [inert]"));
}

function focusReturnTarget(opener: HTMLElement | null | undefined): void {
  // 연 컨트롤이 아직 보이면 그곳으로. 글리프처럼 가리킬 때만 뜨는 단추는 rects 가 비므로, 그 행·창으로 올라간다.
  if (opener?.isConnected && opener.getClientRects().length && !opener.closest("[hidden], [inert]")) {
    // 임무 노드는 Tab으로 들어올 때만 팝오버를 연다. 뷰어를 닫고 되돌리는 초점은 그 고리를 켜지 않는다.
    opener.focus({ preventScroll: true, ...(opener.hasAttribute("data-graph-node") ? { focusVisible: false } : {}) });
    return;
  }
  // 글리프는 가리킬 때만 떠서 닫을 때 사라진다. 그 행의 제목 단추(늘 보임)로 올린다.
  const rowMain = opener?.closest(".side-bar-cluster-row")?.querySelector<HTMLElement>(".side-bar-cluster-row-main");
  if (rowMain?.isConnected && rowMain.getClientRects().length && !rowMain.closest("[hidden], [inert]")) {
    rowMain.focus({ preventScroll: true });
    return;
  }
  const host = opener?.closest<HTMLElement>(".objectives-zoom, .mobile-info-screen, .objectives-m");
  if (host?.isConnected && host.getClientRects().length && !host.closest("[hidden], [inert]")) {
    if (!host.hasAttribute("tabindex")) host.tabIndex = -1;
    host.focus({ preventScroll: true });
    return;
  }
  // 행도 없으면 현재 화면의 채팅 입력으로 돌아간다. 대화 전환·초안 변경은 하지 않는다.
  visibleComposer()?.focus({ preventScroll: true });
}

function closeWindow() {
  const opener = selection?.opener;
  updateSelection(null);
  focusReturnTarget(opener);
}

type Rect = { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
type Direction = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
const DIRECTIONS: readonly Direction[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];
const GAP = 12, MIN_W = 360, MIN_H = 260, ZOOM_CLOSE_CLEARANCE = 8;
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));
function fit(rect: Rect): Rect {
  const area = getConsoleAreaRect();
  const maxW = Math.max(1, area.width - GAP * 2), maxH = Math.max(1, area.height - GAP * 2);
  const w = clamp(rect.w, Math.min(MIN_W, maxW), maxW), h = clamp(rect.h, Math.min(MIN_H, maxH), maxH);
  return { x: clamp(rect.x, area.left + GAP, area.right - GAP - w), y: clamp(rect.y, area.top + GAP, area.bottom - GAP - h), w, h };
}
function visibleZoomCloseRects(): readonly DOMRect[] {
  return [...document.querySelectorAll<HTMLElement>(".objectives-zoom .objectives-zoom-head > button:last-of-type")]
    .filter((node) => !node.closest("[hidden], [inert]") && node.getClientRects().length > 0)
    .map((node) => node.getBoundingClientRect())
    .filter((box) => box.width > 0 && box.height > 0);
}
function overlapsZoomClose(rect: Rect, box: DOMRect): boolean {
  return (
    rect.x < box.right + ZOOM_CLOSE_CLEARANCE &&
    rect.x + rect.w > box.left - ZOOM_CLOSE_CLEARANCE &&
    rect.y < box.bottom + ZOOM_CLOSE_CLEARANCE &&
    rect.y + rect.h > box.top - ZOOM_CLOSE_CLEARANCE
  );
}
/** .objectives-zoom 모달 위에 뜰 때 뒤 모달의 닫기(×) 버튼을 가리지 않도록 위치를 비켜 둔다. */
function avoidZoomClose(rect: Rect): Rect {
  const fitted = fit(rect);
  const closes = visibleZoomCloseRects();
  if (!closes.length) return fitted;
  const blocking = closes.filter((box) => overlapsZoomClose(fitted, box));
  if (!blocking.length) return fitted;
  const area = getConsoleAreaRect();
  const minTop = Math.max(...blocking.map((box) => box.bottom)) + ZOOM_CLOSE_CLEARANCE;
  const availBelow = area.bottom - GAP - minTop;
  if (availBelow >= Math.min(MIN_H, area.height - GAP * 2)) {
    const below = fit({ ...fitted, y: minTop, h: Math.min(fitted.h, availBelow) });
    if (!closes.some((box) => overlapsZoomClose(below, box))) return below;
  }
  const maxRight = Math.min(...blocking.map((box) => box.left)) - ZOOM_CLOSE_CLEARANCE;
  const availLeft = maxRight - (area.left + GAP);
  if (availLeft >= Math.min(MIN_W, area.width - GAP * 2)) {
    const w = Math.min(fitted.w, availLeft);
    const leftSide = fit({ ...fitted, x: maxRight - w, w });
    if (!closes.some((box) => overlapsZoomClose(leftSide, box))) return leftSide;
  }
  return fitted;
}
function defaultRect(): Rect {
  const area = getConsoleAreaRect();
  const composerTop = visibleComposer()?.getBoundingClientRect().top ?? area.bottom - 76;
  return avoidZoomClose({ x: area.right - 732, y: area.top + 72, w: 720, h: Math.min(560, composerTop - 84) });
}
function initialRect(deviceStorage: SubscribableKeyValueStore | null): Rect {
  try {
    const value = JSON.parse(deviceStorage?.get(RECT_KEY) ?? "null") as Rect | null;
    if (value && [value.x, value.y, value.w, value.h].every((part) => typeof part === "number" && Number.isFinite(part))) return avoidZoomClose(value);
  } catch { /* 저장소 없이도 화면 안에서 연다. */ }
  return defaultRect();
}
function recordTime(at: number | null, language: ConsoleLocale, earlier: string): string {
  if (at === null) return earlier;
  const date = new Date(at);
  const locale = language === "ko" ? "ko-KR" : "en-US";
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
  if (date.toDateString() === new Date().toDateString()) return time;
  return `${new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(date)} ${time}`;
}
function saveRect(deviceStorage: SubscribableKeyValueStore | null, rect: Rect) {
  try { deviceStorage?.set(RECT_KEY, JSON.stringify(rect)); } catch { /* 선택적 편의 상태 */ }
}

export function ResultWindowHost({ language = "en", mobile = false }: { readonly language?: ConsoleLocale; readonly mobile?: boolean }) {
  const opened = useSyncExternalStore(subscribe, snapshot, snapshot);
  const objective = useSyncExternalStore(subscribeObjectiveOrFinished, () => opened ? findAnyObjective(opened.objectiveId) : null, () => null);
  const open = opened !== null;
  // 폰에서는 전체 화면 시트다 — 하드웨어·브라우저 뒤로가 아래 화면보다 창을 먼저 닫는다(다른 폰 시트와 같은 계약).
  // 열려 있는 동안 한 번만 올린다: 창 안에서 결과물·첨부를 바꿔도 history 항목은 늘지 않는다.
  useEffect(() => {
    if (!mobile || !open) return;
    let historyId: number | null = pushOverlayHistory(() => { historyId = null; closeWindow(); });
    const releaseLayer = pushBackLayer(closeWindow);
    return () => {
      releaseLayer();
      if (historyId !== null) releaseOverlayHistory(historyId);
    };
  }, [mobile, open]);
  const layerId = usePopupLayerId();
  // 목표가 지워져도 명시적 닫기 전까지 창 틀은 남고, 오래된 증거를 다시 보여 주지는 않는다.
  return (
    <PopupPortal open={opened !== null} layerId={layerId} mode={mobile ? "modal" : "passive"} blocking={mobile} interactive={!mobile}>
      {opened ? <ResultWindow layerId={layerId} opened={opened} objective={objective} language={language} mobile={mobile} /> : null}
    </PopupPortal>
  );
}

function ResultWindow({ layerId, opened, objective, language, mobile }: { readonly layerId: string; readonly opened: Selection; readonly objective: Objective | null; readonly language: ConsoleLocale; readonly mobile: boolean }) {
  const activeServer = useOptionalActiveServerStore();
  const deviceStorage = useOptionalScreenStorage()?.device ?? null;
  const t = getT(language);
  const now = useNow();
  const rootRef = useRef<HTMLDivElement>(null);
  // 폰: 아래 줄(캡션·띠)과 위 임무 칩은 본문 위에 떠 있다 — 높이를 재서 본문이 그 뒤까지 흐르게 한다(CSS가 --m-dock-h, --rw-top-h를 읽는다).
  const footRef = useRef<HTMLDivElement>(null);
  const missionsRef = useRef<HTMLElement>(null);
  useChromeHeightProperty(footRef, rootRef, "--m-dock-h");
  useChromeHeightProperty(missionsRef, rootRef, "--rw-top-h");
  const [rect, setRect] = useState(() => initialRect(deviceStorage));
  const [dragging, setDragging] = useState(false);
  // 지휘관 창과 겹치면 나중에 손댄 쪽이 위다.
  // 임무 창(60)과 그래프 팝업(66)보다 위. 메뉴·토스트(80~)보다는 아래다.
  const zIndex = useFloatingWindowZ(RESULT_WINDOW_ID, 70);
  const drag = usePointerDrag();
  const groups = objective ? objective.missions.map((mission, index) => ({ id: mission.id, n: index + 1, title: missionTitle(mission), records: mission.records, results: objective.results.filter((result) => result.sourceMissionId === mission.id) })).filter((group) => group.results.length > 0) : [];
  const loose = objective?.results.filter((result) => !result.sourceMissionId || !objective.missions.some((mission) => mission.id === result.sourceMissionId)) ?? [];
  if (loose.length) groups.push({ id: "loose", n: 0, title: t("objectives.results.loose"), records: [] as readonly MissionRecord[], results: loose });
  const ordered = groups.flatMap((group) => group.results);
  // 첨부 모드: 라이브 보드에서 같은 id 를 찾는다. 지워졌으면 같은 자리의 이웃을, 하나도 없으면 빈 상태를 보인다.
  const attachmentMode = opened.attachmentId != null;
  const attachments = attachmentMode ? objective?.attachments ?? [] : [];
  const attachmentAt = attachmentMode ? attachments.findIndex((entry) => entry.id === opened.attachmentId) : -1;
  const lastAttachmentAt = useRef(0);
  useEffect(() => { if (attachmentAt >= 0) lastAttachmentAt.current = attachmentAt; }, [attachmentAt]);
  const shownAttachmentAt = attachmentAt >= 0 ? attachmentAt : Math.min(lastAttachmentAt.current, Math.max(attachments.length - 1, 0));
  const attachment = attachmentMode ? attachments[shownAttachmentAt] ?? null : null;
  // 대신 보인 이웃을 선택으로 굳힌다. 옛 자리에 매여 있으면 다른 첨부를 지울 때마다 보던 장이 바뀐다.
  useEffect(() => { if (attachmentMode && attachmentAt < 0 && attachment) updateSelection({ ...opened, attachmentId: attachment.id }); }, [attachmentMode, attachmentAt, attachment, opened]);
  const attachmentLabel = attachment ? t("objectives.att.label", { n: attachment.n }) : "";
  const sharedMode = opened.shared !== undefined;
  // 첨부가 아닌 동안은 공유 폴더를 계속 읽는다 — 증거 모드에서도 실패를 알고, 공유 모드에서도 최신 목록·잘림을 반영한다.
  const sharedFolder = useSharedFolder(objective, !attachmentMode);
  const sharedList = sharedFolder.list;
  const sharedEntries = sharedMode ? sharedList?.entries ?? opened.shared?.entries ?? [] : [];
  const sharedGroups = groupSharedFolderEntries(sharedEntries);
  const sharedOrdered = sharedGroups.flatMap((item) => item.entries);
  const shared = sharedOrdered.find((entry) => entry.path === opened.shared?.path) ?? sharedOrdered[0] ?? null;
  const sharedIndex = sharedOrdered.findIndex((entry) => entry.path === shared?.path);
  const result = attachmentMode || sharedMode ? null : ordered.find((item) => item.id === opened.resultId) ?? ordered[0] ?? null;
  const group = groups.find((item) => item.results.some((entry) => entry.id === result?.id));
  const index = ordered.findIndex((item) => item.id === result?.id);
  const choose = (id: string) => {
    // 끝에서 비활성화되는 화살표에 초점을 남기지 않는다. 채팅 초점은 건드리지 않는다.
    if (document.activeElement?.classList.contains("objectives-att-view-step")) rootRef.current?.focus({ preventScroll: true });
    updateSelection({ ...opened, resultId: id });
  };
  const chooseGroup = (id: string) => { const first = groups.find((item) => item.id === id)?.results[0]; if (first) choose(first.id); };
  const chooseAttachment = (id: string) => {
    // 다음 종류에서 사라지는 이미지 화살표에 초점을 남기지 않는다. 채팅 초점은 건드리지 않는다.
    if (document.activeElement?.classList.contains("objectives-att-view-step")) rootRef.current?.focus({ preventScroll: true });
    updateSelection({ ...opened, attachmentId: id });
  };
  const chooseShared = (path: string) => {
    if (!opened.shared) return;
    if (document.activeElement?.classList.contains("objectives-att-view-step")) rootRef.current?.focus({ preventScroll: true });
    updateSelection({ ...opened, shared: { entries: sharedEntries, path } });
  };
  const sharedName = shared?.path.split("/").at(-1) ?? "";
  useEffect(() => {
    if (!sharedMode && !attachmentMode && objective && objective.results.length === 0 && opened.resultId === null && sharedList) {
      const first = groupSharedFolderEntries(sharedList.entries)[0]?.entries[0];
      if (first) {
        updateSelection({ objectiveId: opened.objectiveId, resultId: null, opener: opened.opener, shared: { entries: sharedList.entries, path: first.path } });
      }
    }
  }, [sharedMode, attachmentMode, objective, opened, sharedList]);
  const heading = t(attachmentMode ? "objectives.objective.memo" : sharedMode ? "objectives.shared.title" : "objectives.results.title");
  const title = shared ? sharedName : result ? result.kind === "evidence" ? result.label ?? result.name : result.kind === "pr" ? result.label ?? result.observation.title ?? `${result.owner}/${result.repo} #${result.number}` : result.label ?? t("objectives.results.artifact.untitled") : t("objectives.results.title");
  const [focusedInside, setFocusedInside] = useState(true);
  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: rootRef,
    dismissOnOutsidePointer: false,
    dismissOnEscape: mobile || focusedInside,
    onDismiss: (reason) => {
      if (reason === "escape") {
        const root = rootRef.current;
        if (!root || root.closest("[inert]")) return;
      }
      closeWindow();
    },
  });
  useEffect(() => { rootRef.current?.focus({ preventScroll: true }); setFocusedInside(true); }, [opened.opener, opened.objectiveId]);
  useEffect(() => {
    const strip = rootRef.current?.querySelector<HTMLElement>(".objectives-rw-strip");
    const current = strip?.querySelector<HTMLElement>("[aria-current=true]");
    if (!strip || !current) return;
    const stripRect = strip.getBoundingClientRect(), currentRect = current.getBoundingClientRect();
    // 줄만 즉시 가로로 움직인다. 선택 칸을 가운데에 두되 양 끝에서는 스크롤 범위 안에 남긴다.
    strip.scrollLeft = clamp(strip.scrollLeft + currentRect.left - stripRect.left - strip.clientLeft - (strip.clientWidth - currentRect.width) / 2, 0, strip.scrollWidth - strip.clientWidth);
  }, [opened.objectiveId, result?.id, attachment?.id, shared?.path]);
  const [recordsCollapsed, setRecordsCollapsed] = useState(false);
  useEffect(() => { setRecordsCollapsed(false); }, [group?.id]);
  useLayoutEffect(() => {
    if (mobile) return;
    setRect((current) => {
      const next = avoidZoomClose(current);
      return next.x === current.x && next.y === current.y && next.w === current.w && next.h === current.h ? current : next;
    });
  }, [mobile, opened.opener, opened.objectiveId]);
  useEffect(() => {
    const resize = () => setRect((current) => avoidZoomClose(current));
    return subscribeConsoleAreaResize(resize);
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const root = rootRef.current;
      if (!root || !root.contains(document.activeElement) || root.closest("[inert]") || event.defaultPrevented || event.isComposing) return;
      if (event.target instanceof Element && (event.target.closest(".objectives-rw-menu") || event.target.closest(".objectives-rw-switch") && (event.key !== "Escape" || event.target.closest("[aria-expanded=true]")))) return;
      if (mobile && event.key === "Tab") {
        const focusable = [...root.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], [tabindex='0']")].filter((node) => node.getClientRects().length > 0);
        const at = focusable.indexOf(document.activeElement as HTMLElement);
        if (focusable.length && (at < 0 || (event.shiftKey ? at === 0 : at === focusable.length - 1))) {
          event.preventDefault(); focusable[event.shiftKey ? focusable.length - 1 : 0]!.focus();
        }
        return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable=true], .objectives-result-markdown"))) return;
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault(); event.stopPropagation();
        if (attachmentMode) {
          const next = attachments[shownAttachmentAt + (event.key === "ArrowLeft" ? -1 : 1)];
          if (next) chooseAttachment(next.id);
        } else if (sharedMode) {
          const next = sharedOrdered[sharedIndex + (event.key === "ArrowLeft" ? -1 : 1)];
          if (next) chooseShared(next.path);
        } else {
          const next = ordered[index + (event.key === "ArrowLeft" ? -1 : 1)];
          if (next) choose(next.id);
        }
      } else if ((event.key === "ArrowUp" || event.key === "ArrowDown") && !attachmentMode && !sharedMode) {
        event.preventDefault(); event.stopPropagation();
        const next = groups[groups.findIndex((item) => item.id === group?.id) + (event.key === "ArrowUp" ? -1 : 1)];
        if (next) chooseGroup(next.id);
      }
      // 비모달 창: Tab은 브라우저의 정상 순서를 그대로 따른다.
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  });
  const start = (event: ReactPointerEvent<HTMLElement>, direction?: Direction) => {
    if (mobile || event.button !== 0 || !event.isPrimary || (!direction && (event.target as Element).closest("button, select, a"))) return;
    event.preventDefault();
    rootRef.current?.focus({ preventScroll: true });
    const origin = rect, px = event.clientX, py = event.clientY;
    let latest = origin, frame = 0;
    drag(event, event.currentTarget, {
      onStart: () => setDragging(true),
      onMove: (next) => {
        const dx = next.clientX - px, dy = next.clientY - py;
        let { x, y, w, h } = origin;
        if (!direction) { x += dx; y += dy; }
        else {
          const area = getConsoleAreaRect();
          if (direction.includes("e")) w = clamp(origin.w + dx, MIN_W, area.right - GAP - origin.x);
          if (direction.includes("s")) h = clamp(origin.h + dy, MIN_H, area.bottom - GAP - origin.y);
          if (direction.includes("w")) { x = clamp(origin.x + dx, area.left + GAP, origin.x + origin.w - MIN_W); w = origin.x + origin.w - x; }
          if (direction.includes("n")) { y = clamp(origin.y + dy, area.top + GAP, origin.y + origin.h - MIN_H); h = origin.y + origin.h - y; }
        }
        latest = fit({ x, y, w, h });
        if (!frame) frame = requestAnimationFrame(() => { frame = 0; setRect(latest); });
      },
      onEnd: (end) => {
        cancelAnimationFrame(frame); setDragging(false);
        setRect(end ? latest : fit(origin));
        if (end) saveRect(deviceStorage, latest);
      },
    });
  };
  const label = (item: typeof groups[number]) => `${item.n || "—"} · ${item.title}`;
  const narrow = !mobile && rect.w < 520;
  const hasSteps = !attachmentMode && (sharedMode ? sharedOrdered.length > 1 : result !== null && ordered.length > 1);
  const safeArtifactUrl = result && result.kind === "artifact" ? safeExternalResultUrl(result.url) : null;
  const fixedOrigin = getFixedOrigin(rootRef.current ?? getConsoleAreaPopupRoot());
  return <div ref={rootRef} className={`objectives-result-window${sharedMode ? " is-shared" : ""}${attachmentMode ? " is-attachment" : ""}${mobile ? " is-mobile" : ""}${narrow ? " is-narrow" : ""}${dragging ? " is-dragging" : ""}`} role="dialog" aria-modal={mobile} aria-label={`${heading} · ${objective?.title ?? ""}`} tabIndex={-1} onFocus={() => setFocusedInside(true)} onBlur={(event) => { const next = event.relatedTarget as Node | null; if (!next || (!rootRef.current?.contains(next) && !(next instanceof Element && next.closest(".objectives-rw-menu")))) setFocusedInside(false); }} onPointerDownCapture={() => focusFloatingWindow(RESULT_WINDOW_ID)} style={mobile ? undefined : { left: rect.x - fixedOrigin.x, top: rect.y - fixedOrigin.y, width: rect.w, height: rect.h, zIndex }}>
    <header className="objectives-rw-head" onPointerDown={(event) => start(event)}>
      <span className="objectives-rw-titles"><span className="objectives-rw-heading">{heading}</span>
      <span className="objectives-rw-objective" title={objective?.title}>{objective?.title}</span></span>
      {narrow ? <span className="objectives-rw-grip" aria-hidden="true" title={objective?.title}>⠿</span> : null}
      {narrow && group ? <MissionSwitcher label={t("objectives.missions.title")} value={group.id} options={groups.map((item) => ({ value: item.id, label: `${label(item)} (${item.results.length})` }))} onChange={chooseGroup} /> : null}
      {objective && !attachmentMode ? <SourceSwitch objective={objective} opened={opened} sharedMode={sharedMode} folder={sharedFolder} t={t} /> : null}
      {!mobile ? <button type="button" className="objectives-rw-reset" aria-label={t("objectives.results.window.reset")} title={t("objectives.results.window.reset")} onClick={() => { const next = defaultRect(); setRect(next); saveRect(deviceStorage, next); }}>↺</button> : null}
      <button type="button" className="objectives-rw-close" aria-label={t("objectives.detail.close")} title={t("objectives.detail.close")} onClick={closeWindow}><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" /></svg></button>
    </header>
    <div className="objectives-rw-body">
      {sharedMode || attachmentMode ? null : <nav ref={missionsRef} className="objectives-rw-missions" aria-label={t("objectives.missions.title")}>
        {groups.map((item) => <button key={item.id} type="button" aria-pressed={item.id === group?.id} title={label(item)} onClick={() => chooseGroup(item.id)}><span>{item.n || "—"}</span><span className="objectives-rw-mission-title">{item.title}</span><span>{item.results.length}</span></button>)}
      </nav>}
      <div className="objectives-rw-main">
        {group && !shared ? (
          <div className="objectives-rw-mission-head">
            <div className="objectives-rw-mission-row">
              <b>{label(group)}</b>
              {group.records.length > 1 ? (
                <button
                  type="button"
                  className="objectives-rw-records-toggle"
                  aria-expanded={!recordsCollapsed}
                  onClick={() => setRecordsCollapsed((current) => !current)}
                >
                  {t("objectives.records.count", { index: group.n, count: group.records.length })}
                  <span aria-hidden="true">{recordsCollapsed ? "+" : "−"}</span>
                </button>
              ) : null}
            </div>
            {group.records.length > 0 && !recordsCollapsed ? (
              <ol className={`objectives-rw-records${group.records.length === 1 ? " is-single" : ""}`} aria-label={t("objectives.records.count", { index: group.n, count: group.records.length })}>
                {group.records.map((record) => (
                  <li key={record.id} className="objectives-rw-record">
                    <div className="objectives-rw-record-meta">
                      <span>{recordTime(record.at, language, t("objectives.records.earlier"))}</span>
                      <span aria-hidden="true">·</span>
                      <span className={record.kind === "redone" ? "is-redone" : undefined}>
                        {t(record.kind === "redone" ? "objectives.records.redone" : "objectives.records.done")}
                      </span>
                    </div>
                    <div className="objectives-rw-record-lines">
                      {record.lines.map((line, at) => (
                        <div key={at} className={at === 0 ? "objectives-rw-record-head" : "objectives-rw-record-line"}>
                          <LinkText text={line} />
                        </div>
                      ))}
                    </div>
                  </li>
                ))}
              </ol>
            ) : null}
          </div>
        ) : null}
        <div className={`objectives-rw-stage${hasSteps ? " has-steps" : ""}`}>
          {attachmentMode
            ? attachment
              ? <img className="objectives-rw-image" key={attachment.id} src={resolveObjectiveMediaUrl(attachmentFileUrl(opened.objectiveId, attachment.id), activeServer)} alt={attachmentLabel} draggable={false} />
              : <p className="objectives-result-textstate" role="status">{t("objectives.results.window.empty")}</p>
            : sharedMode && sharedFolder.failed
              ? <p className="objectives-result-textstate" role="status">{t("objectives.shared.failed")}</p>
            : sharedMode && !shared && sharedList === null && objective !== null
              ? <p className="objectives-result-textstate" role="status">{t("objectives.results.loading")}</p>
            : sharedMode && !shared
              ? <p className="objectives-result-textstate" role="status">{t("objectives.shared.empty")}</p>
            : shared ? !sharedFolderPreviewable(shared)
              ? <div className="objectives-rw-link-card"><div className="objectives-rw-artifact"><b>{sharedName}</b><span>{t("objectives.shared.noPreview")} · {bytesLabel(shared.bytes)}</span><a href={resolveObjectiveMediaUrl(sharedFileUrl(opened.objectiveId, shared.path, true), activeServer)} download>{t("objectives.shared.download")}</a></div></div>
              : shared.kind === "image"
                ? <img className="objectives-rw-image" key={shared.path} src={resolveObjectiveMediaUrl(sharedFileUrl(opened.objectiveId, shared.path), activeServer)} alt={sharedName} draggable={false} />
                : <SharedFileTextContent key={shared.path} t={t} objectiveId={opened.objectiveId} entry={shared} plain={!/\.(md|markdown|json)$/i.test(sharedName)} />
            : !result || !objective ? <p className="objectives-result-textstate" role="status">{t(!sharedMode && sharedFolder.failed && (objective?.results.length ?? 0) === 0 ? "objectives.shared.failed" : "objectives.results.window.empty")}</p>
            : result.kind === "evidence" ? result.mediaType === "text/plain"
              ? <EvidenceTextContent key={`${result.id}:${result.evidenceId}`} t={t} src={resultFileUrl(objective.id, result)} name={result.name} />
              : <img className="objectives-rw-image" key={`${result.id}:${result.evidenceId}`} src={resolveObjectiveMediaUrl(resultFileUrl(objective.id, result), activeServer)} alt={title} draggable={false} />
            : <div className="objectives-rw-link-card">{result.kind === "pr" ? <PrRow result={result} t={t} language={language} now={now} missionTag="" /> : <div className="objectives-rw-artifact"><b>{title}</b><span>claude.ai</span>{result.note ? <p>{result.note}</p> : null}<p>{t("objectives.results.artifact.notice")}</p>{safeArtifactUrl ? <a href={safeArtifactUrl} target="_blank" rel="noopener noreferrer">{t("objectives.results.artifact.newTab")} ↗</a> : result.url ? <span>{result.url}</span> : null}</div>}</div>}
          {attachmentMode
            ? attachments.length > 1 && attachment ? <>
            <button type="button" className="objectives-att-view-step is-prev" aria-label={t("objectives.results.window.previous")} disabled={shownAttachmentAt <= 0} onClick={() => { const previous = attachments[shownAttachmentAt - 1]; if (previous) chooseAttachment(previous.id); }}><ChevronGlyph direction="left" /></button>
            <button type="button" className="objectives-att-view-step is-next" aria-label={t("objectives.results.window.next")} disabled={shownAttachmentAt >= attachments.length - 1} onClick={() => { const next = attachments[shownAttachmentAt + 1]; if (next) chooseAttachment(next.id); }}><ChevronGlyph direction="right" /></button>
          </> : null
            : sharedMode && hasSteps ? <>
            <button type="button" className="objectives-att-view-step is-prev" aria-label={t("objectives.shared.previous")} disabled={sharedIndex <= 0} onClick={() => { const previous = sharedOrdered[sharedIndex - 1]; if (previous) chooseShared(previous.path); }}><ChevronGlyph direction="left" /></button>
            <button type="button" className="objectives-att-view-step is-next" aria-label={t("objectives.shared.next")} disabled={sharedIndex >= sharedOrdered.length - 1} onClick={() => { const next = sharedOrdered[sharedIndex + 1]; if (next) chooseShared(next.path); }}><ChevronGlyph direction="right" /></button>
          </> : hasSteps ? <>
            <button type="button" className="objectives-att-view-step is-prev" aria-label={t("objectives.results.window.previous")} disabled={index <= 0} onClick={() => { const previous = ordered[index - 1]; if (previous) choose(previous.id); }}><ChevronGlyph direction="left" /></button>
            <button type="button" className="objectives-att-view-step is-next" aria-label={t("objectives.results.window.next")} disabled={index >= ordered.length - 1} onClick={() => { const next = ordered[index + 1]; if (next) choose(next.id); }}><ChevronGlyph direction="right" /></button>
          </> : null}
        </div>
        <div ref={footRef} className="objectives-rw-foot">
        {attachmentMode
          ? attachment ? <div className="objectives-rw-caption" aria-live="polite"><b>{attachmentLabel}</b><span>{t("objectives.att.position", { n: shownAttachmentAt + 1, count: attachments.length })}{` · ${attachment.name}`}{attachment.width && attachment.height ? ` · ${attachment.width}×${attachment.height}` : ""}</span></div> : null
          : shared ? <div className="objectives-rw-caption" aria-live="polite"><b>{sharedName}</b>{shared.path !== sharedName ? <span className="is-mono">{shared.path}</span> : null}<span>{t("objectives.att.position", { n: sharedIndex + 1, count: sharedOrdered.length })} · {bytesLabel(shared.bytes)} · {absolute(shared.modifiedAt, language)}{sharedFolder.list?.truncated ? ` · ${t("objectives.shared.truncated")}` : ""}</span><a className="objectives-rw-download" href={resolveObjectiveMediaUrl(sharedFileUrl(opened.objectiveId, shared.path, true), activeServer)} download>{t("objectives.shared.download")}</a></div>
        : result ? <div className="objectives-rw-caption" aria-live="polite"><b>{title}</b>{result.note && result.kind === "evidence" ? <span><LinkText text={result.note} /></span> : null}<span>{t("objectives.att.position", { n: index + 1, count: ordered.length })}{result.kind === "evidence" ? ` · ${result.name} · ${bytesLabel(result.bytes)}${result.width && result.height ? ` · ${result.width}×${result.height}` : ""} · ${absolute(result.capturedAt, language)}` : ""}</span></div> : null}
        {attachmentMode
          ? attachments.length > 0 ? <nav className="objectives-rw-strip" aria-label={heading}>
          <div className="objectives-rw-strip-group">{attachments.map((entry) => <button key={entry.id} type="button" aria-current={entry.id === attachment?.id} aria-label={t("objectives.att.open", { label: t("objectives.att.label", { n: entry.n }), name: entry.name })} title={`${t("objectives.att.label", { n: entry.n })} · ${entry.name}`} onClick={() => chooseAttachment(entry.id)}><img src={resolveObjectiveMediaUrl(attachmentFileUrl(opened.objectiveId, entry.id), activeServer)} alt="" loading="lazy" draggable={false} /></button>)}</div>
        </nav> : null
          : sharedMode ? <nav className="objectives-rw-strip" aria-label={t("objectives.shared.title")}>
          {sharedGroups.map((item) => <div key={item.id} className="objectives-rw-strip-group"><span className="objectives-rw-strip-n">{t(`objectives.shared.group.${item.id}`)}</span>{item.entries.map((entry) => <button key={entry.path} type="button" aria-current={entry.path === shared?.path} aria-label={t("objectives.shared.openAria", { name: entry.path })} title={entry.path} onClick={() => chooseShared(entry.path)}>{entry.kind === "image" && sharedFolderPreviewable(entry) ? <img src={resolveObjectiveMediaUrl(sharedFileUrl(opened.objectiveId, entry.path), activeServer)} alt="" loading="lazy" draggable={false} /> : <span>{entry.path.split("/").at(-1)?.match(/\.([^.]+)$/)?.[1]?.toUpperCase().slice(0, 5) ?? t("objectives.shared.kind.file")}</span>}</button>)}</div>)}
        </nav> : <nav className="objectives-rw-strip" aria-label={t("objectives.results.title")}>
          {groups.map((item) => <div key={item.id} className="objectives-rw-strip-group"><span className="objectives-rw-strip-n" title={label(item)}>{item.n || "—"}</span>{item.results.map((entry) => <button key={entry.id} type="button" aria-current={entry.id === result?.id} aria-label={`${label(item)} · ${resultLabel(entry, t("objectives.results.artifact.untitled"))}`} title={resultLabel(entry, t("objectives.results.artifact.untitled"))} onClick={() => choose(entry.id)}>{entry.kind === "evidence" && entry.mediaType !== "text/plain" ? <img src={resolveObjectiveMediaUrl(resultFileUrl(opened.objectiveId, entry), activeServer)} alt="" loading="lazy" draggable={false} /> : <span>{entry.kind === "evidence" ? entry.name.split(".").at(-1)?.toUpperCase().slice(0, 5) ?? "TXT" : entry.kind === "pr" ? "PR" : "↗"}</span>}</button>)}</div>)}
        </nav>}
        </div>
      </div>
    </div>
    {!mobile ? DIRECTIONS.map((direction) => <span key={direction} className={`objectives-result-resize is-${direction}`} aria-hidden="true" onPointerDown={(event) => start(event, direction)} />) : null}
  </div>;
}

/**
 * 증거 ↔ 공유 폴더 전환 — 같은 창에서 다른 쪽 목록으로 옮겨 간다.
 * 폴더가 비었으면 서지 않는다. 읽기 실패는 남긴다 — 누르면 그 모드에서 실패 문구를 본다.
 */
function SourceSwitch({ objective, opened, sharedMode, folder, t }: { readonly objective: Objective; readonly opened: Selection; readonly sharedMode: boolean; readonly folder: { readonly list: { readonly entries: readonly SharedFolderEntry[] } | null; readonly failed: boolean }; readonly t: ReturnType<typeof getT> }) {
  const entries = folder.list?.entries ?? [];
  const first = groupSharedFolderEntries(entries)[0]?.entries[0];
  if (!sharedMode && !first && !(folder.failed && objective.results.length > 0)) return null;
  if (sharedMode && objective.results.length === 0) return null;
  const label = t(sharedMode ? "objectives.results.title" : "objectives.shared.title");
  const toggle = () => updateSelection(sharedMode ? { objectiveId: opened.objectiveId, resultId: null, opener: opened.opener } : { objectiveId: opened.objectiveId, resultId: null, opener: opened.opener, shared: { entries, path: first?.path ?? "" } });
  return <button type="button" className="objectives-rw-source" aria-label={label} title={label} onClick={toggle}>{label}</button>;
}

function MissionSwitcher({ label, value, options, onChange }: { readonly label: string; readonly value: string; readonly options: readonly SelectOption[]; readonly onChange: (id: string) => void }) {
  const select = useSelect({ value, options, onChange });
  return <div {...select.rootProps} className={`${select.rootProps.className} objectives-rw-switch`}>
    <button {...select.triggerProps} className="fc-select__trigger" aria-label={label}><span className="fc-select__value">{options.find((item) => item.value === value)?.label}</span><ChevronGlyph direction="down" className="fc-select__caret" /></button>
    <PopupPortal open={select.isOpen} mode="modal">
      <ul {...select.listboxProps} className={`${select.listboxProps.className} objectives-rw-menu`} aria-label={label}>{options.map((item, index) => <li key={item.value} {...select.getOptionProps(index)} className="fc-select__option">{item.label}<MenuCheckGlyph className="fc-select__check" size={14} /></li>)}</ul>
    </PopupPortal>
  </div>;
}

function resultLabel(result: ObjectiveResult, untitled: string): string {
  return result.label ?? (result.kind === "evidence" ? result.name : result.kind === "pr" ? `${result.owner}/${result.repo} #${result.number}` : untitled);
}
