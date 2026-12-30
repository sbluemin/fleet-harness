import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useAnchoredPopover } from "@fleet-console/ui/anchored-popover";
import { getConsoleAreaRect, getFixedOrigin } from "@fleet-console/ui/console-area";
import { getOwnerDocument, getOwnerWindow, PopupPortal, usePopupDismiss, usePopupLayerId } from "@fleet-console/ui/popup-layer";

import type { Translate } from "@fleet-console/i18n";
import { useT as useConsoleT } from "../../../core/client/src/i18n/index.js";
import { prefersReducedMotion } from "./motion.js";
import type { ModelRoster } from "@fleet-console/protocol/features/models/shared/models";
import { modelCoordinateDisplay, type ModelCoordinateValue } from "../../models/client/components/model-coordinate-picker.js";
import { ModelCoordinateList, useRoleThresholds } from "../../models/client/components/model-coordinate-list.js";
import type { ModelGuideRole } from "@fleet-console/protocol/features/models/runtime/src/model-family";
import { COMMANDER_PRESET } from "@fleet-console/protocol/features/objectives/shared/types";

import {
  consumeCommodoreComposerSettingsRequest,
  readCommodoreComposerSettingsRequest,
  requestCommodoreComposerSettings,
  requestModelsPage,
  subscribeCommodoreComposerSettingsRequest,
  type CommodoreComposerSettingsSection,
} from "./commodore-conversation-nav.js";
import { clearTheaterInboxReturnCallback, consumeTheaterInboxReturnCallback } from "./theaters/theater-inbox/store.js";
import { commanderByJudgment, commanderCoordinates, commanderValue, commodoreCoordinates, commodoreValue } from "./commodore-controls.js";
import { CommodoreJudgmentMark, CommodoreRoleInsignia } from "./commodore-glyphs.js";
import { ProviderMark, useRoutingPoolData, type RoutingPoolData } from "./commodore-routing-pool.js";
import { effortWord, RankMark, roleGuide, type RoleGuide } from "./commodore-intelligence.js";
import { setCommodoreCommander, setCommodoreCoordinates, useCommodoreName, useCommodoreRoster, type useCommodore } from "./commodore-state.js";
import { CommodoreTheaters } from "./commodore-theater-tab.js";
import { useCommodoreList } from "./commodore-list.js";
import type { CommodoreMessageKey } from "./i18n/index.js";
import { getT as getCommodoreT } from "./i18n/index.js";

/**
 * 데스크톱 사령관 대화(메인·컴패니언·더 월드)의 설정 칩과 팝오버 — 사령관 모델 · 지휘관 모델 · 작전 구역 3개 칩이
 * 입력창 위 줄 왼쪽 끝에 서고(진행 줄은 그 줄 가운데, 쿼터는 오른쪽 끝).
 * 역할은 글자 대신 공급자 아이콘 귀퉁이의 역할 표식(사령관 별 배지·지휘관 안테나)이 말하고, 마우스를 올리거나 초점이 들면
 * 그 자리에서 모델·강도가 펼쳐진다. 칩을 누르면 칩에 매달린 팝오버가 입력창 위로 쓸 수 있는 높이만큼 뜬다.
 * 열린 동안 칩 줄 자체가 탭 줄이 되어 ←/→ 로 칸을 옮긴다. 라우팅 풀은 모든 사령관 공통이라 칩으로 싣지 않고 좌측 「모델」 페이지에서 다룬다.
 * 지휘관(목표) 대화·폰·TaskForce·Theater Inbox 입력창은 이 부품을 싣지 않는다.
 */

type T = Translate<CommodoreMessageKey>;
type CommodoreView = NonNullable<ReturnType<typeof useCommodore>["view"]>;

export { requestCommodoreComposerSettings, type CommodoreComposerSettingsSection };
const SECTIONS: readonly CommodoreComposerSettingsSection[] = ["commodore", "commander", "theaters"];

/** 대화가 서기까지 기다리는 상한 — 그보다 늦게 선 대화는 옛 요청으로 칸을 열지 않는다. */
const REQUEST_TTL_MS = 10_000;

/** 열림·칸 전환·높이 흐름의 이징(--ease-spring)과 닫힘·페이드 이징(--ease-glide) — 승인 시안 v2 수치 그대로다. */
const OPEN_EASE = "cubic-bezier(0.16, 1, 0.3, 1)";
const CLOSE_EASE = "cubic-bezier(0.4, 0.14, 0.2, 1)";
const MOTION_MS = { open: 340, openFade: 180, openContent: 360, section: 420, sectionContent: 360, content: 360, close: 200 } as const;
type HeightChange = "section" | "content";

interface SettingsPopoverPlacement {
  readonly left: number;
  readonly width: number;
  /** 입력창 위 줄에서는 위로 열려 아래 끝(bottom)을, 레일에서는 왼쪽으로 열려 위 끝(top)을 준다. */
  readonly bottom?: number;
  readonly top?: number;
  readonly maxHeight: number;
  readonly nub: number;
}

const POPOVER_MAX_WIDTH = 520;
const POPOVER_GAP = 6;
const POPOVER_NUB_EDGE = 18;
const POPOVER_TOP_RESERVE = 52;
const VIEWPORT_MARGIN = 8;

function placeSettingsPopover(chips: HTMLElement, chip: HTMLElement, panel: HTMLElement | null): SettingsPopoverPlacement {
  const area = getConsoleAreaRect(getOwnerWindow(chips));
  const origin = getFixedOrigin(panel ?? chips);
  const conv = chips.closest(".objectives-commodore-conversation") ?? chips.closest(".group-chat") ?? chips.parentElement;
  const topRow = chips.closest(".conversation-composer-top") ?? chips;
  const rawConvR = conv?.getBoundingClientRect();
  const convLeft = rawConvR ? rawConvR.left - origin.x : 0;
  const convRight = rawConvR ? rawConvR.right - origin.x : area.width;
  const convTop = rawConvR ? rawConvR.top - origin.y : 0;
  const convWidth = rawConvR ? rawConvR.width : area.width;
  const chipR = chip.getBoundingClientRect();
  const topR = topRow.getBoundingClientRect();
  const gutter = Math.max(16, Math.min(48, convWidth * 0.04));
  const width = Math.max(0, Math.min(POPOVER_MAX_WIDTH, convWidth - gutter * 2, area.width - VIEWPORT_MARGIN * 2));
  const cx = (chipR.left - origin.x) + chipR.width / 2;
  let left = Math.max(convLeft + gutter, Math.min(cx - width / 2, convRight - gutter - width));
  // 꼬리가 모서리 반경과 겹치지 않게 칩 중심이 팝오버 끝에서 18px 안쪽에 오도록 필요한 만큼만 여백 안쪽으로(대화 칸 끝 8px까지) 민다.
  if (cx - left > width - POPOVER_NUB_EDGE) left = Math.min(convRight - VIEWPORT_MARGIN - width, cx + POPOVER_NUB_EDGE - width);
  if (cx - left < POPOVER_NUB_EDGE) left = Math.max(convLeft + VIEWPORT_MARGIN, cx - POPOVER_NUB_EDGE);
  left = Math.max(VIEWPORT_MARGIN, Math.min(left, area.width - width - VIEWPORT_MARGIN));
  const edge = Math.max(VIEWPORT_MARGIN, Math.min((topR.top - origin.y) - POPOVER_GAP, area.height - VIEWPORT_MARGIN));
  const minTop = Math.max(VIEWPORT_MARGIN, convTop + POPOVER_TOP_RESERVE);
  // 높이 상한을 두지 않는다 — 공급자가 많아도 입력창 위 줄부터 대화 머리 아래까지 쓸 수 있는 만큼 목록을 한 번에 보인다.
  const maxHeight = Math.max(120, edge - minTop);
  const nub = Math.max(POPOVER_NUB_EDGE, Math.min(width - POPOVER_NUB_EDGE, cx - left));
  return { left, width, bottom: area.height - edge, maxHeight, nub };
}

/** 레일 플라이아웃과 같은 규칙 — 누른 칩 높이에 서되, 레일 높이 안에서 최소 이만큼은 보이도록 위로 당긴다. */
const RAIL_POPOVER_MIN = 360;
const RAIL_POPOVER_GAP = 10;

/**
 * 레일 자리(데스크톱 컨텍스트 레일의 세로 묶음) — 팝오버는 레일 왼쪽, 누른 칩 높이에 뜬다. 레일 상자(머리 아래 ~ 입력 독 위) 안에서
 * 아래로 넘치지 않게 위로 당기고, 대화 칸 왼쪽 여백 안에서 폭을 정한다. 꼬리는 두지 않는다(레일의 다른 플라이아웃과 같다).
 */
function placeRailSettingsPopover(chips: HTMLElement, chip: HTMLElement, panel: HTMLElement | null): SettingsPopoverPlacement {
  const area = getConsoleAreaRect(getOwnerWindow(chips));
  const origin = getFixedOrigin(panel ?? chips);
  const rail = (chips.closest(".context-rail-overlay") ?? chips).getBoundingClientRect();
  const conv = (chips.closest(".conversation-main") ?? chips.closest(".objectives-commodore-conversation") ?? chips.parentElement ?? chips).getBoundingClientRect();
  const chipR = chip.getBoundingClientRect();
  const right = rail.left - RAIL_POPOVER_GAP;
  const width = Math.max(0, Math.min(POPOVER_MAX_WIDTH, right - Math.max(conv.left, area.left) - VIEWPORT_MARGIN));
  const left = Math.max(VIEWPORT_MARGIN, right - width - origin.x);
  const floor = Math.min(rail.bottom, area.bottom - VIEWPORT_MARGIN);
  const ceiling = Math.max(rail.top, area.top + VIEWPORT_MARGIN);
  const minHeight = Math.min(RAIL_POPOVER_MIN, floor - ceiling);
  const top = Math.max(ceiling, Math.min(chipR.top, floor - minHeight));
  return { left, width, top: top - origin.y, maxHeight: Math.max(0, floor - top), nub: 0 };
}

/* ── 칩 줄 + 칩 앵커 팝오버 ── */

export function CommodoreComposerSettings({ t, commodoreId, view, disabled = false, rail = false, onFail, onClear, onOpenChange }: {
  readonly t: T;
  readonly commodoreId: string;
  readonly view: CommodoreView;
  readonly disabled?: boolean;
  /**
   * 데스크톱 컨텍스트 레일의 세로 묶음(B안)으로 선다 — 58px 캡슐 안에 세 칸이 디바이더로 나뉘어 세로로 쌓이고, 칸마다 공급자 표식과 짧은 낱말이 선다.
   * 모델·강도 전체는 마우스를 올리거나 키보드 초점이 들면 레일 왼쪽 말풍선이 말한다. 팝오버는 레일 왼쪽으로 열린다. 거짓이면 입력창 위 줄(폰)이다.
   */
  readonly rail?: boolean;
  readonly onFail: (error: unknown) => void;
  readonly onClear: () => void;
  readonly onOpenChange?: (open: boolean) => void;
}) {
  const ct = useConsoleT();
  const { state, defaults } = view;
  const [open, setOpen] = useState<CommodoreComposerSettingsSection | null>(null);
  const [closing, setClosing] = useState(false);
  const [placement, setPlacement] = useState<SettingsPopoverPlacement | null>(null);
  const [popoverSlide, setPopoverSlide] = useState(false);
  /** Esc로 닫고 칩에 초점이 돌아온 순간의 이름표 말풍선을 한 번만 눌러 둔다. */
  const [tipMuted, setTipMuted] = useState(false);
  const chipsRef = useRef<HTMLDivElement | null>(null);
  const inlineRef = useRef<HTMLDivElement | null>(null);
  const chipRefs = useRef(new Map<CommodoreComposerSettingsSection, HTMLButtonElement>());
  const anchor = rail && open ? chipRefs.current.get(open) : null;
  const { present, surfaceRef } = useAnchoredPopover({
    active: open && anchor ? { id: open, anchor, value: open } : null,
    side: "right",
    onSuperseded: () => setOpen(null),
  });
  const panelRef = rail ? surfaceRef : inlineRef;
  // 레일은 닫기를 누른 순간 입력을 놓되, 역전환이 끝날 때까지 마지막 칸과 위치를 유지한다.
  const displayed = rail ? present?.value ?? null : open;
  const layerId = usePopupLayerId();
  const panelId = useId();
  const titleId = useId();
  const name = useCommodoreName(commodoreId, t);
  const theaterCount = useCommodoreList().find((row) => row.commodoreId === commodoreId)?.theaters.length ?? 0;
  const agentRoster = useCommodoreRoster("agent");
  const launchRoster = useCommodoreRoster("launch");
  const pool = useRoutingPoolData(launchRoster, t);
  const labels = launchLabels(t);

  const chipIndicator = useSlidingIndicator(chipsRef, !rail && open !== null && !closing ? `[data-section="${open}"]` : null, `${open ?? ""}:${commodoreDisplayKey(state)}:${theaterCount}`);
  const place = rail ? placeRailSettingsPopover : placeSettingsPopover;
  // 레일 칩의 이름표 말풍선 — 레일 스크롤 상자 밖(팝업 층)에 그려 상자에 잘리지 않는다. 열린 칩·누른 직후에는 말하지 않는다.
  const [railTip, setRailTip] = useState<CommodoreComposerSettingsSection | null>(null);

  useEffect(() => {
    onOpenChange?.(open !== null && !closing);
  }, [open, closing, onOpenChange]);

  // 칸 높이의 흐름 — 칸 전환(420ms)·내용 변화(360ms) 때 마지막 자연 높이에서 새 자연 높이로 흐르고, 끝나면 height:auto 로 돌아간다.
  const motion = useRef<{ anim: Animation | null; natural: number; section: CommodoreComposerSettingsSection | null }>({ anim: null, natural: 0, section: null });
  const closingRef = useRef(false);
  const flowHeight = useCallback((change: HeightChange) => {
    const panel = panelRef.current;
    if (!panel || closingRef.current) return;
    const m = motion.current;
    const running = m.anim !== null && m.anim.playState === "running";
    const from = running ? panel.getBoundingClientRect().height : m.natural;
    m.anim?.cancel();
    m.anim = null;
    const to = panel.getBoundingClientRect().height;
    m.natural = to;
    if (prefersReducedMotion() || typeof panel.animate !== "function" || from <= 0 || Math.abs(from - to) < 1) {
      panel.classList.remove("is-flowing");
      return;
    }
    // 높이 보간 중 본문이 넘쳐 잠깐 세로 스크롤바가 서지 않게 애니메이션이 끝날 때까지만 overflow를 숨긴다.
    panel.classList.add("is-flowing");
    const anim = panel.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: MOTION_MS[change], easing: OPEN_EASE });
    m.anim = anim;
    const settle = () => { if (m.anim === anim) { m.anim = null; panel.classList.remove("is-flowing"); } };
    anim.onfinish = settle;
    anim.oncancel = settle;
  }, [panelRef]);

  const syncPlacement = useCallback((section: CommodoreComposerSettingsSection) => {
    const chips = chipsRef.current;
    const chip = chipRefs.current.get(section);
    if (!chips || !chip) return;
    setPlacement(place(chips, chip, panelRef.current));
  }, [place, panelRef]);

  // 열려 있는 동안 창 크기·대화 폭·칩 너비 변화에 맞춰 팝오버 위치와 꼬리를 따라잡는다.
  useLayoutEffect(() => {
    if (displayed === null) { setPlacement(null); return; }
    syncPlacement(displayed);
    let frame = 0;
    let last = "";
    const track = () => {
      const chips = chipsRef.current;
      const chip = chipRefs.current.get(displayed);
      if (chips && chip) {
        const next = place(chips, chip, panelRef.current);
        const key = `${next.left},${next.width},${next.bottom},${next.top},${next.maxHeight},${next.nub}`;
        if (key !== last) {
          last = key;
          setPlacement(next);
        }
      }
      frame = window.requestAnimationFrame(track);
    };
    frame = window.requestAnimationFrame(track);
    return () => window.cancelAnimationFrame(frame);
  }, [displayed, syncPlacement, place, panelRef]);

  const close = useCallback((refocus: boolean, returnToOpener = false) => {
    if (open === null || closingRef.current) return;
    const finishReturn = () => {
      if (returnToOpener) return consumeTheaterInboxReturnCallback("settings");
      clearTheaterInboxReturnCallback();
      return false;
    };
    const panel = panelRef.current;
    if (rail || !panel || prefersReducedMotion() || typeof panel.animate !== "function") {
      motion.current.anim?.cancel();
      motion.current.anim = null;
      panel?.classList.remove("is-flowing");
      setPopoverSlide(false);
      setOpen(null);
      const returned = finishReturn();
      if (!returned && refocus) {
        const targetChip = chipRefs.current.get(open);
        if (targetChip) {
          getOwnerWindow(targetChip)?.focus?.();
          targetChip.focus({ preventScroll: true });
        }
      }
      return;
    }
    const m = motion.current;
    m.anim?.cancel();
    closingRef.current = true;
    setClosing(true);
    const closedSection = open;
    const anim = panel.animate(
      [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(6px) scale(0.98)" }],
      { duration: MOTION_MS.close, easing: CLOSE_EASE, fill: "forwards" },
    );
    m.anim = anim;
    anim.onfinish = () => {
      if (m.anim !== anim) return;
      m.anim = null;
      closingRef.current = false;
      setClosing(false);
      setPopoverSlide(false);
      setOpen(null);
      const returned = finishReturn();
      if (!returned && refocus) {
        const targetChip = chipRefs.current.get(closedSection);
        if (targetChip) {
          getOwnerWindow(targetChip)?.focus?.();
          targetChip.focus({ preventScroll: true });
        }
      }
    };
  }, [open, rail, panelRef]);

  // 닫히는 중에 칩을 다시 누르면 닫힘을 멈추고 지금 보이는 상태에서 그 칸으로 다시 연다.
  const reopen = (section: CommodoreComposerSettingsSection) => {
    if (closingRef.current) {
      motion.current.anim?.cancel();
      motion.current.anim = null;
      closingRef.current = false;
      setClosing(false);
      setPopoverSlide(open !== null && open !== section);
    }
    setOpen(section);
  };

  const toggle = (section: CommodoreComposerSettingsSection) => {
    if (closingRef.current) { reopen(section); return; }
    if (open === section) { close(false, true); return; }
    setPopoverSlide(open !== null);
    setOpen(section);
  };

  useLayoutEffect(() => {
    const m = motion.current;
    if (open === null) { m.section = null; m.natural = 0; return; }
    const previous = m.section;
    const change: "open" | HeightChange = previous === null ? "open" : previous !== open ? "section" : "content";
    m.section = open;
    if (closingRef.current) return;
    const panel = panelRef.current;
    if (!panel) return;
    if (rail) return;
    if (change === "open") {
      m.natural = panel.getBoundingClientRect().height;
      if (prefersReducedMotion()) return;
      panel.animate?.([{ transform: "translateY(8px) scale(0.96)" }, { transform: "none" }], { duration: MOTION_MS.open, easing: OPEN_EASE });
      panel.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: MOTION_MS.openFade, easing: CLOSE_EASE });
      const head = panel.querySelector(".commodore-settings-popover-head");
      const items = Array.from(panel.querySelectorAll(".commodore-composer-panel-body > div > * > *"));
      [head, ...items].filter((node): node is Element => node !== null).slice(0, 8).forEach((child, index) => {
        child.animate?.(
          [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }],
          { duration: MOTION_MS.openContent, delay: 40 + index * 30, easing: OPEN_EASE, fill: "backwards" },
        );
      });
      return;
    }
    flowHeight(change);
    if (change === "section" && !prefersReducedMotion()) {
      const direction = previous !== null && SECTIONS.indexOf(open) < SECTIONS.indexOf(previous) ? -1 : 1;
      panel.querySelector(".commodore-composer-panel-body > *")?.animate?.(
        [{ opacity: 0, transform: `translateX(${direction * 18}px)` }, { opacity: 1, transform: "none" }],
        { duration: MOTION_MS.sectionContent, easing: OPEN_EASE },
      );
    }
  });

  // 칸 안의 내용이 스스로 바뀌어도(작전 구역 추가·설정 읽기·모델 고르기) 높이가 흐른다.
  useEffect(() => {
    if (rail) return;
    const body = panelRef.current?.querySelector(".commodore-composer-panel-body > *");
    if (!body || typeof ResizeObserver === "undefined") return;
    let lastHeight = -1;
    let frame = 0;
    const observer = new ResizeObserver((entries) => {
      const height = entries[0]?.contentRect.height ?? 0;
      if (Math.abs(height - lastHeight) < 0.5) return;
      const first = lastHeight < 0;
      lastHeight = height;
      if (first) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => flowHeight("content"));
    });
    observer.observe(body);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [open, flowHeight, panelRef, rail]);

  // 사령관이 바뀌거나 입력이 잠기면 즉시 닫는다. 새 사령관의 열기 요청과 같은 렌더에 겹쳐도 요청을 지우지 않도록 먼저 실행한다.
  const dismiss = () => {
    motion.current.anim?.cancel();
    motion.current.anim = null;
    panelRef.current?.classList.remove("is-flowing");
    closingRef.current = false;
    setClosing(false);
    setPopoverSlide(false);
    setOpen(null);
  };
  const previousCommodoreIdRef = useRef(commodoreId);
  useEffect(() => {
    if (previousCommodoreIdRef.current === commodoreId) return;
    previousCommodoreIdRef.current = commodoreId;
    clearTheaterInboxReturnCallback();
    dismiss();
  }, [commodoreId]);
  useEffect(() => { if (disabled) dismiss(); }, [disabled]);

  // 바깥에서 온 열기 요청(빈 상태 「작전 구역 추가」·더 월드 구역 인스펙터 설정 등) — 그 칸을 연다.
  const request = useSyncExternalStore(
    subscribeCommodoreComposerSettingsRequest,
    readCommodoreComposerSettingsRequest,
    readCommodoreComposerSettingsRequest,
  );
  useEffect(() => {
    if (!request || request.commodoreId !== commodoreId) return;
    consumeCommodoreComposerSettingsRequest(request.nonce);
    if (Date.now() - request.at > REQUEST_TTL_MS) return;
    reopen(request.section);
  }, [request, commodoreId]); // eslint-disable-line react-hooks/exhaustive-deps -- reopen 은 최신 상태를 읽는다.

  // Esc 뒤 초점이 돌아온 칩의 이름표 말풍선은 다음 누름·키 입력까지 눌러 둔다.
  useEffect(() => {
    if (!tipMuted) return;
    const clear = () => setTipMuted(false);
    document.addEventListener("pointerdown", clear, true);
    document.addEventListener("keydown", clear, true);
    return () => {
      document.removeEventListener("pointerdown", clear, true);
      document.removeEventListener("keydown", clear, true);
    };
  }, [tipMuted]);

  // 바깥 누름·Esc는 팝업 층 스택을 따른다 — 자손 층과 아직 전환 전인 좌표 메뉴 포털 안의 누름은 열어 둔다. 캡슐 누름은 닫고 초점은 그대로 둔다.
  const anchorRefs = useMemo(() => [chipsRef] as const, []);
  usePopupDismiss({
    open: open !== null && !closing,
    layerId,
    surfaceRef: panelRef,
    anchorRefs,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      const target = event?.target instanceof Element ? event.target : null;
      if (reason === "outside") {
        // 칸이 연 미전환 body 포털(예: 셀렉트·모달) 안의 누름도 열어 둔다.
        if (target?.closest?.("[aria-modal='true'], .fc-select__popup, [role='menu'], [role='listbox'], [role='dialog']")) return;
        close(false, false);
        return;
      }
      if (reason === "escape") {
        if (target?.closest?.("[aria-modal='true'], .quota-popover, [role='menu']")) return;
        setTipMuted(true);
        close(true, true);
      }
    },
  });

  const onChipKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    // 포털이 팝업 층에 서 있어도 Tab은 열린 창 안으로 들어간다 — 열린 동안 칩 줄 다음의 첫 조작으로 보낸다.
    if (event.key === "Tab" && open !== null && !closing && !event.shiftKey) {
      const first = focusableIn(panelRef.current)[0];
      if (first) {
        event.preventDefault();
        getOwnerWindow(first)?.focus?.();
        first.focus({ preventScroll: true });
        return;
      }
    }
    if (open === null || closing) return;
    // 레일의 세로 묶음은 ↑/↓ 로도 칸을 옮긴다.
    const forward = event.key === "ArrowRight" || (rail && event.key === "ArrowDown");
    const backward = event.key === "ArrowLeft" || (rail && event.key === "ArrowUp");
    if (!forward && !backward && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const at = SECTIONS.indexOf(open);
    const nextIndex = event.key === "Home" ? 0 : event.key === "End" ? SECTIONS.length - 1 : (at + (forward ? 1 : SECTIONS.length - 1)) % SECTIONS.length;
    const next = SECTIONS[nextIndex]!;
    setPopoverSlide(next !== open);
    setOpen(next);
    chipRefs.current.get(next)?.focus({ preventScroll: true });
  };

  // 열린 창 안의 Tab은 칩 줄이 아니라 창의 조작 사이를 돈다 — 첫 조작에서 Shift+Tab, 마지막에서 Tab이 순환한다.
  const onPanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab" || closing) return;
    const items = focusableIn(panelRef.current);
    if (items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const active = getOwnerDocument(panelRef.current)?.activeElement ?? document.activeElement;
    if (event.shiftKey) {
      if (active === first) { event.preventDefault(); last.focus({ preventScroll: true }); }
      return;
    }
    if (active === last) { event.preventDefault(); first.focus({ preventScroll: true }); }
  };

  const server = useMachine();
  const act = (work: () => Promise<void>) => { onClear(); void work().catch(onFail); };
  const commodoreDisplay = modelCoordinateDisplay(agentRoster, commodoreValue(state), defaults, labels);
  const judgment = commanderByJudgment(state);
  const commanderDisplay = modelCoordinateDisplay(launchRoster, commanderValue(state), COMMANDER_PRESET, labels);
  const commanderWord = judgment ? t("commodore.settings.commanderJudgment") : commanderDisplay.words.model;
  // 칩 표식의 경고 점 — 도는 모델이 꺼졌거나 공급자가 사라졌을 때, 지휘관이 라우팅인데 풀을 쓸 수 없을 때만.
  const commodoreWarning = commodoreDisplay.off;
  const commanderWarning = commanderDisplay.off || (judgment && (pool.unavailable || (pool.entries.length > 0 && pool.usableCount === 0)));
  const commodoreGuide = roleGuide("overseer", pool.thresholds);
  const commanderGuide = roleGuide("lead", pool.thresholds);
  // 라우팅 풀은 모든 사령관 공통 — 칩 줄에 칸이 없으므로 「라우팅 풀 열기」는 창을 닫고 「모델」 페이지의 라우팅 풀로 보낸다.
  const openPool = () => { close(false); requestModelsPage("pool", server); };
  const tabLabel = (section: CommodoreComposerSettingsSection) => section === "commodore" ? t("commodore.settings.model")
    : section === "commander" ? t("commodore.settings.commander")
      : ct("theaterInbox.theaters.page");
  const chip = (section: CommodoreComposerSettingsSection, aria: string, tip: string | null, body: ReactNode) => (
    <button
      ref={(element) => { if (element) chipRefs.current.set(section, element); else chipRefs.current.delete(section); }}
      type="button"
      data-section={section}
      data-tip={rail ? undefined : tip ?? undefined}
      className={`commodore-composer-chip${section === "theaters" ? "" : " is-role"}`}
      aria-expanded={open === section && !closing}
      aria-controls={open === section ? panelId : undefined}
      aria-label={aria}
      disabled={disabled}
      onClick={() => { setRailTip(null); toggle(section); }}
      {...(rail ? {
        onPointerEnter: (event: ReactPointerEvent<HTMLButtonElement>) => { if (event.pointerType !== "touch") setRailTip(section); },
        onPointerLeave: () => setRailTip((current) => current === section ? null : current),
        onFocus: (event: ReactFocusEvent<HTMLButtonElement>) => { if (event.currentTarget.matches(":focus-visible")) setRailTip(section); },
        onBlur: () => setRailTip((current) => current === section ? null : current),
      } : {})}
    >{body}</button>
  );
  const coordinateTitle = (display: ReturnType<typeof modelCoordinateDisplay>) => display.title;
  const commodoreAria = `${t("commodore.settings.model")}: ${coordinateTitle(commodoreDisplay)}`;
  const commanderAria = `${t("commodore.settings.commander")}: ${judgment ? commanderWord : coordinateTitle(commanderDisplay)}`;
  const theatersAria = `${ct("theaterInbox.theaters.page")} ${theaterCount}`;
  const railTipText = railTip === "commodore" ? coordinateTitle(commodoreDisplay)
    : railTip === "commander" ? (judgment ? t("commodore.settings.commanderJudgmentHint") : coordinateTitle(commanderDisplay))
      : railTip === "theaters" ? String(theaterCount) : "";
  const railChips = rail ? (
    <div ref={chipsRef} className={`commodore-composer-chips is-rail${open !== null && !closing ? " is-open" : ""}`} role="group" aria-label={t("commodore.composerSettings.region", { name })} onKeyDown={onChipKeyDown}>
      {chip("commodore", commodoreAria, null, (
        <RailCoordinate role="commodore" display={commodoreDisplay} warning={commodoreWarning} />
      ))}
      <hr className="commodore-composer-chips-div" aria-hidden="true" />
      {chip("commander", commanderAria, null, judgment ? (
        <RailCoordinate role="commander" warning={commanderWarning} />
      ) : (
        <RailCoordinate role="commander" display={commanderDisplay} warning={commanderWarning} />
      ))}
      <hr className="commodore-composer-chips-div" aria-hidden="true" />
      {chip("theaters", theatersAria, null, (
        <>
          <span className="commodore-composer-chip-mark">
            <svg className="commodore-composer-chip-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4.5h4l1.2 1.4h5.8v6.6h-11z" /></svg>
            <span className="commodore-composer-chip-count">{theaterCount}</span>
          </span>
        </>
      ))}
    </div>
  ) : null;
  const panel = displayed !== null ? (
    <div className={`commodore-settings-popover-clip${rail ? " anchored-popover-content" : ""}`}>
      <div className="commodore-settings-popover-head">
        <div className="commodore-settings-popover-title">
          <span key={displayed} className="commodore-settings-popover-title-in">
            <strong id={titleId}>{displayed !== "theaters" ? <CommodoreRoleInsignia role={displayed} className="commodore-settings-popover-insignia" /> : null}{tabLabel(displayed)}</strong>
            <span className="commodore-settings-popover-scope"><b>{name}</b> · {t("commodore.composerSettings.scope")}</span>
          </span>
        </div>
        <button type="button" className="commodore-composer-panel-close" aria-label={t("commodore.composerSettings.close")} title={t("commodore.composerSettings.close")} onClick={() => close(!rail, true)}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" /></svg>
        </button>
      </div>
      <div className="commodore-composer-panel-body" role="tabpanel"><div key={displayed}>
        {displayed === "commodore" ? (
          <ModelCoordinateList
            roster={agentRoster}
            value={commodoreValue(state)}
            fallback={defaults}
            labels={labels}
            ariaLabel={t("commodore.drawer.modelAria")}
            guide={commodoreGuide}
            speed
            onPick={(next) => act(() => setCommodoreCoordinates(commodoreId, commodoreCoordinates(state, defaults, next)))}
          />
        ) : null}
        {displayed === "commander" ? (
          <ModelCoordinateList
            roster={launchRoster}
            value={commanderValue(state)}
            fallback={COMMANDER_PRESET}
            labels={labels}
            ariaLabel={t("commodore.settings.commanderAria")}
            extras={[{
              id: "commodore-judgment",
              label: t("commodore.settings.commanderJudgment"),
              hint: t("commodore.settings.commanderJudgmentHint"),
              icon: <CommodoreJudgmentMark />,
              active: judgment,
              summary: commanderGuide ? <JudgmentPoolSummary t={t} pool={pool} guide={commanderGuide} onOpenPool={openPool} /> : null,
              onPick: () => act(() => setCommodoreCommander(commodoreId, null)),
            }]}
            guide={commanderGuide}
            autoEffort
            speed
            onPick={(next) => act(() => setCommodoreCommander(commodoreId, commanderCoordinates(state, next)))}
          />
        ) : null}
        {displayed === "theaters" ? (
            <div className="commodore-composer-panel-theaters"><CommodoreTheaters commodoreId={commodoreId} /></div>
        ) : null}
      </div></div>
    </div>
  ) : null;
  return (
    <>
      {rail ? railChips : <div ref={chipsRef} className={`commodore-composer-chips${open !== null && !closing ? " is-open" : ""}${tipMuted ? " is-tip-muted" : ""}`} role="group" aria-label={t("commodore.composerSettings.region", { name })} onKeyDown={onChipKeyDown}>
        <span
          className={`commodore-composer-chip-ind${open !== null && !closing ? " is-open" : ""}${chipIndicator?.placed ? " is-placed" : ""}`}
          style={chipIndicator ? { left: chipIndicator.left, width: chipIndicator.width } : undefined}
          aria-hidden="true"
        />
        {chip("commodore", commodoreAria, null, (
          <RoleCoordinate role="commodore" display={commodoreDisplay} warning={commodoreWarning} />
        ))}
        {chip("commander", commanderAria, null, judgment ? (
          <RoleCoordinate role="commander" judgmentWord={commanderWord} warning={commanderWarning} />
        ) : (
          <RoleCoordinate role="commander" display={commanderDisplay} warning={commanderWarning} />
        ))}
        {chip("theaters", theatersAria, ct("theaterInbox.theaters.page"), (
          <>
            <svg className="commodore-composer-chip-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4.5h4l1.2 1.4h5.8v6.6h-11z" /></svg>
            <span className="commodore-composer-chip-count">{theaterCount}</span>
          </>
        ))}
      </div>}
      {rail && railTip !== null && displayed === null && !tipMuted ? (
        <RailChipTip anchor={chipRefs.current.get(railTip) ?? null} title={tabLabel(railTip)} detail={railTipText} />
      ) : null}
      <PopupPortal open={displayed !== null} layerId={layerId} mode={open === null ? "passive" : "modal"}>
        {displayed !== null ? (
          <div
            ref={panelRef}
            id={panelId}
            className={`commodore-settings-popover${rail ? " is-rail anchored-popover" : popoverSlide ? " is-placed" : ""}${closing ? " is-closing" : ""}`}
            inert={open === null}
            aria-hidden={open === null || undefined}
            role="dialog"
            aria-labelledby={titleId}
            onKeyDown={onPanelKeyDown}
            style={placement === null ? { visibility: "hidden" } : {
              left: placement.left,
              width: placement.width,
              ...(placement.top !== undefined ? { top: placement.top } : { bottom: placement.bottom }),
              maxHeight: placement.maxHeight,
              transformOrigin: rail ? undefined : `${placement.nub}px calc(100% + ${POPOVER_GAP}px)`,
            }}
          >
          {rail ? <div className="anchored-popover-window">{panel}</div> : panel}
          {rail ? null : (
            <span
              className="commodore-settings-popover-nub"
              style={placement ? { left: placement.nub } : undefined}
              aria-hidden="true"
            />
          )}
          </div>
        ) : null}
      </PopupPortal>
    </>
  );
}

function commodoreDisplayKey(state: CommodoreView["state"]): string {
  const speed = state.speed ?? (state.fast === true ? "fast" : state.fast === false ? "standard" : "");
  return `${state.model ?? ""}:${state.effort ?? ""}:${speed}:${state.commanderModel ?? ""}:${state.commanderEffort ?? ""}`;
}

function launchLabels(t: T) {
  return {
    effort: t("commodore.board.commander.effortAria"),
    auto: t("commodore.board.commander.effortAuto"),
    loading: t("commodore.board.launch.loading"),
    empty: t("commodore.board.launch.empty"),
    off: t("commodore.board.launch.off"),
    fallback: t("commodore.board.launch.fallback"),
    providerRemoved: t("commodore.board.launch.providerRemoved"),
    chooseAnotherModel: t("commodore.board.launch.chooseAnotherModel"),
  };
}


/**
 * 역할 칩의 몸 — 공급자 아이콘(라우팅이면 라우팅 글리프) 귀퉁이에 역할 표식이 붙고, 오른쪽에 모델·강도가 접혀 있다.
 * 칩 줄에 마우스를 올리거나 초점이 들면 그 자리에서 낱말이 펼쳐진다(`.commodore-composer-chips:hover`). 역할 글자는 쓰지 않는다.
 */
function RoleCoordinate({ role, display, judgmentWord, warning }: {
  readonly role: "commodore" | "commander";
  readonly display?: ReturnType<typeof modelCoordinateDisplay>;
  readonly judgmentWord?: string;
  readonly warning: boolean;
}) {
  const removed = display?.struck && display.removedProvider ? display.removedProvider : null;
  return (
    <>
      <span className="commodore-composer-chip-mark">
        {display ? <ProviderMark provider={removed ? null : display.provider} /> : <CommodoreJudgmentMark />}
        <CommodoreRoleInsignia role={role} className="commodore-composer-chip-insignia" />
        {warning ? <span className="commodore-composer-chips-warn" aria-hidden="true" /> : null}
      </span>
      <span className="commodore-composer-chip-words" aria-hidden="true">
        <span>
          {display ? (
            <>
              {removed ? <span className="fc-coord-provider-name">{removed}</span> : null}
              <span className={`commodore-composer-chip-value fc-coord-trigger-model${display.struck ? " is-off" : ""}`}>{display.words.model}</span>
              {display.words.effort ? <><span className="fc-coord-trigger-dot">·</span><span className="fc-coord-trigger-effort">{display.words.effort}</span></> : null}
              {display.badge ? <span className="fc-coord-trigger-badge">{display.badge}</span> : null}
            </>
          ) : <span className="commodore-composer-chip-value">{judgmentWord}</span>}
        </span>
      </span>
    </>
  );
}

/**
 * 레일 칸의 몸 — 칸에 맞춘 공급자 아이콘(라우팅이면 라우팅 글리프) 하나와 귀퉁이 역할 표식만 선다. 낱말(모델 이름·「라우팅」)은 싣지 않고,
 * 모델·강도와 전체 좌표는 칸의 접근 이름과 레일 왼쪽 말풍선이 말한다. 꺼진 모델은 아이콘을 흐리게 둔다.
 */
function RailCoordinate({ role, display, warning }: {
  readonly role: "commodore" | "commander";
  readonly display?: ReturnType<typeof modelCoordinateDisplay>;
  readonly warning: boolean;
}) {
  const removed = display?.struck && display.removedProvider ? display.removedProvider : null;
  return (
    <span className={`commodore-composer-chip-mark${display?.struck ? " is-off" : ""}`}>
      {display ? <ProviderMark provider={removed ? null : display.provider} /> : <CommodoreJudgmentMark />}
      <CommodoreRoleInsignia role={role} className="commodore-composer-chip-insignia" />
      {warning ? <span className="commodore-composer-chips-warn" aria-hidden="true" /> : null}
    </span>
  );
}

/** 레일 칸의 이름표 말풍선 — 칸 왼쪽, 칸 높이에 선다. 팝업 층에 그려 레일 스크롤 상자에 잘리지 않는다. */
function RailChipTip({ anchor, title, detail }: { readonly anchor: HTMLElement | null; readonly title: string; readonly detail: string }) {
  const tipRef = useRef<HTMLDivElement | null>(null);
  const layerId = usePopupLayerId();
  useLayoutEffect(() => {
    const element = tipRef.current;
    if (!element || !anchor?.isConnected) return;
    const origin = getFixedOrigin(element);
    const rail = (anchor.closest(".context-rail-overlay") ?? anchor).getBoundingClientRect();
    const rect = anchor.getBoundingClientRect();
    element.style.left = `${Math.round(rail.left - RAIL_POPOVER_GAP - element.offsetWidth - origin.x)}px`;
    element.style.top = `${Math.round(rect.top + 6 - origin.y)}px`;
  }, [anchor, title, detail]);
  if (!anchor) return null;
  return (
    <PopupPortal open layerId={layerId} mode="passive">
      <div ref={tipRef} className="commodore-rail-tip" aria-hidden="true">
        <strong>{title}</strong>
        {detail ? <span>{detail}</span> : null}
      </div>
    </PopupPortal>
  );
}

/** 열린 창 안에서 Tab이 도는 조작들 — 보이지 않는(display:none·숨은) 조작은 뺀다. */
function focusableIn(panel: HTMLElement | null): HTMLElement[] {
  if (!panel) return [];
  const selector = "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";
  return Array.from(panel.querySelectorAll<HTMLElement>(selector)).filter((node) => node.getClientRects().length > 0);
}

/**
 * 고른 단추를 따라 미끄러지는 면 — 그 단추의 offsetLeft·offsetWidth 로 left·width 를 옮긴다(CSS 트랜지션).
 * 처음 자리에는 미끄러지지 않고 바로 선다(`placed` 전에는 트랜지션이 없다).
 * 목록 박스 폭은 그대로인데 칩만 호버로 넓어질 수 있어, 칩 너비도 함께 본다. 그 변화는 슬라이드 없이 바로 따라가 알약이 칩과 어긋나지 않는다.
 */
function useSlidingIndicator(listRef: { readonly current: HTMLElement | null }, selector: string | null, key: unknown): { readonly left: number; readonly width: number; readonly placed: boolean } | null {
  const [indicator, setIndicator] = useState<{ readonly left: number; readonly width: number; readonly placed: boolean } | null>(null);
  const measure = useCallback((allowSlide: boolean) => {
    if (!selector) { setIndicator(null); return; }
    const button = listRef.current?.querySelector<HTMLElement>(selector);
    if (!button) { setIndicator(null); return; }
    setIndicator((previous) => ({ left: button.offsetLeft, width: button.offsetWidth, placed: allowSlide && previous !== null }));
  }, [listRef, selector]);

  useLayoutEffect(() => {
    measure(true);
  }, [measure, key]);

  useEffect(() => {
    const list = listRef.current;
    if (!list || !selector || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure(false));
    observer.observe(list);
    for (const button of list.querySelectorAll<HTMLElement>(".commodore-composer-chip")) observer.observe(button);
    return () => observer.disconnect();
  }, [listRef, selector, measure]);

  return indicator;
}

/** 지휘관 「라우팅」 행 아래 — 지금 풀의 추천 모델(켜 둔 강도 기준, MAX 포함)과 지금 못 쓰는 모델 수. 없어도 경고하지 않는다. */
function JudgmentPoolSummary({ t, pool, guide, onOpenPool }: {
  readonly t: T;
  readonly pool: RoutingPoolData;
  readonly guide: RoleGuide;
  readonly onOpenPool: () => void;
}) {
  if (pool.loading || pool.unavailable) return null;
  if (pool.entries.length === 0) {
    return (
      <p className="commodore-intel-judge">
        <span className="commodore-intel-dot" aria-hidden="true" />
        {t("commodore.intel.judgeEmpty")}
        <button type="button" className="commodore-intel-link" onClick={onOpenPool}>{t("commodore.intel.openPool")}</button>
      </p>
    );
  }
  const ready = pool.entries.filter((item) => item.status.kind === "ok" && item.lead);
  const resting = pool.entries.filter((item) => item.status.kind !== "ok" && item.lead);
  if (ready.length === 0) {
    return (
      <p className="commodore-intel-judge">
        <span className="commodore-intel-dot" aria-hidden="true" />
        {t("commodore.intel.judgeNone", { t: guide.threshold })}
        <button type="button" className="commodore-intel-link" onClick={onOpenPool}>{t("commodore.intel.openPool")}</button>
      </p>
    );
  }
  return (
    <p className="commodore-intel-judge">
      <RankMark role="lead" />
      {t("commodore.intel.judgeSome", { n: ready.length, total: pool.entries.length })}
      {ready.map((item) => (
        <span key={item.entry.id} className="commodore-intel-judge-who">
          <ProviderMark provider={item.provider} />
          {item.name}
          {item.lead ? <small>{t("commodore.intel.from", { effort: effortWord(item.lead.effort) })}</small> : null}
        </span>
      ))}
      {resting.length > 0 ? <small>· {t("commodore.intel.judgeResting", { n: resting.length })}</small> : null}
      {ready.some((item) => item.lead?.effort === "max") ? <small>· {t("commodore.intel.insMaxOnly")}</small> : null}
    </p>
  );
}

/**
 * 단일 에이전트(제독 등)의 컨텍스트 레일 모델·강도·속도 선택 칩 및 좌향 팝오버.
 * 사령관 `CommodoreComposerSettings(rail)`의 칩(`RailCoordinate`)·말풍선(`RailChipTip`)·위치 계산(`placeRailSettingsPopover`)·
 * 팝오버(`useAnchoredPopover` + `PopupPortal` + `ModelCoordinateList`)를 그대로 공유한다.
 */
export function SingleRoleModelRailSettings({
  name,
  title,
  language,
  roster,
  value,
  fallback,
  scopeNote,
  disabled = false,
  testId,
  guideRole,
  onPick,
}: {
  readonly name: string;
  readonly title: string;
  readonly language: "en" | "ko";
  readonly roster: ModelRoster | null;
  readonly value: ModelCoordinateValue;
  readonly fallback: ModelCoordinateValue;
  readonly scopeNote?: string;
  readonly disabled?: boolean;
  readonly testId?: string;
  /** 지능 추천 기준선을 그릴 역할. 없으면 지원 단계 수만 보인다. */
  readonly guideRole?: ModelGuideRole;
  readonly onPick: (next: ModelCoordinateValue) => void;
}) {
  const t = getCommodoreT(language);
  const thresholds = useRoleThresholds(guideRole !== undefined);
  const guide = guideRole ? roleGuide(guideRole, thresholds) : null;
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<SettingsPopoverPlacement | null>(null);
  const [tipVisible, setTipVisible] = useState(false);
  const [tipMuted, setTipMuted] = useState(false);
  const chipsRef = useRef<HTMLDivElement | null>(null);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const layerId = usePopupLayerId();
  const panelId = useId();
  const titleId = useId();

  const { present, surfaceRef } = useAnchoredPopover({
    active: open && chipRef.current ? { id: "single-model", anchor: chipRef.current, value: true } : null,
    side: "right",
    onSuperseded: () => setOpen(false),
  });
  const displayed = present !== null;
  const labels = launchLabels(t);
  const display = modelCoordinateDisplay(roster, value, fallback, labels);
  const warning = display.off;
  const aria = `${title}: ${display.title}`;

  useLayoutEffect(() => {
    if (!displayed) { setPlacement(null); return; }
    const sync = () => {
      if (chipsRef.current && chipRef.current) {
        setPlacement(placeRailSettingsPopover(chipsRef.current, chipRef.current, surfaceRef.current));
      }
    };
    sync();
    let frame = 0;
    let last = "";
    const track = () => {
      if (chipsRef.current && chipRef.current) {
        const next = placeRailSettingsPopover(chipsRef.current, chipRef.current, surfaceRef.current);
        const key = `${next.left},${next.width},${next.top},${next.maxHeight}`;
        if (key !== last) {
          last = key;
          setPlacement(next);
        }
      }
      frame = window.requestAnimationFrame(track);
    };
    frame = window.requestAnimationFrame(track);
    return () => window.cancelAnimationFrame(frame);
  }, [displayed, surfaceRef]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  useEffect(() => {
    if (!tipMuted) return;
    const clear = () => setTipMuted(false);
    document.addEventListener("pointerdown", clear, true);
    document.addEventListener("keydown", clear, true);
    return () => {
      document.removeEventListener("pointerdown", clear, true);
      document.removeEventListener("keydown", clear, true);
    };
  }, [tipMuted]);

  const anchorRefs = useMemo(() => [chipsRef] as const, []);
  usePopupDismiss({
    open,
    layerId,
    surfaceRef,
    anchorRefs,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      const target = event?.target instanceof Element ? event.target : null;
      if (reason === "outside") {
        if (target?.closest?.("[aria-modal='true'], .fc-select__popup, [role='menu'], [role='listbox'], [role='dialog']")) return;
        setOpen(false);
        return;
      }
      if (reason === "escape") {
        if (target?.closest?.("[aria-modal='true'], .quota-popover, [role='menu']")) return;
        setTipMuted(true);
        setOpen(false);
        chipRef.current?.focus({ preventScroll: true });
      }
    },
  });

  const onPanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") return;
    const items = focusableIn(surfaceRef.current);
    if (items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const active = getOwnerDocument(surfaceRef.current)?.activeElement ?? document.activeElement;
    if (event.shiftKey) {
      if (active === first) { event.preventDefault(); last.focus({ preventScroll: true }); }
      return;
    }
    if (active === last) { event.preventDefault(); first.focus({ preventScroll: true }); }
  };

  return (
    <>
      <div
        ref={chipsRef}
        className={`commodore-composer-chips is-rail${open ? " is-open" : ""}`}
        role="group"
        aria-label={t("commodore.composerSettings.region", { name })}
      >
        <button
          ref={chipRef}
          type="button"
          data-section="commodore"
          data-testid={testId}
          className="commodore-composer-chip is-role"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          aria-label={aria}
          disabled={disabled}
          onClick={() => { setTipVisible(false); setOpen((prev) => !prev); }}
          onPointerEnter={(event) => { if (event.pointerType !== "touch") setTipVisible(true); }}
          onPointerLeave={() => setTipVisible(false)}
          onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) setTipVisible(true); }}
          onBlur={() => setTipVisible(false)}
        >
          <RailCoordinate role="commodore" display={display} warning={warning} />
        </button>
      </div>
      {tipVisible && !displayed && !tipMuted ? (
        <RailChipTip anchor={chipRef.current} title={title} detail={display.title} />
      ) : null}
      <PopupPortal open={displayed} layerId={layerId} mode={open ? "modal" : "passive"}>
        {displayed ? (
          <div
            ref={surfaceRef}
            id={panelId}
            className="commodore-settings-popover is-rail anchored-popover"
            data-testid={testId ? `${testId}-popover` : undefined}
            inert={!open}
            aria-hidden={!open || undefined}
            role="dialog"
            aria-labelledby={titleId}
            onKeyDown={onPanelKeyDown}
            style={placement === null ? { visibility: "hidden" } : {
              left: placement.left,
              width: placement.width,
              top: placement.top,
              maxHeight: placement.maxHeight,
            }}
          >
            <div className="anchored-popover-window">
              <div className="commodore-settings-popover-clip anchored-popover-content">
                <div className="commodore-settings-popover-head">
                  <div className="commodore-settings-popover-title">
                    <span className="commodore-settings-popover-title-in">
                      <strong id={titleId}>
                        <CommodoreRoleInsignia role="commodore" className="commodore-settings-popover-insignia" />
                        {title}
                      </strong>
                      <span className="commodore-settings-popover-scope"><b>{name}</b> · {scopeNote ?? t("commodore.composerSettings.scope")}</span>
                    </span>
                  </div>
                  <button
                    type="button"
                    className="commodore-composer-panel-close"
                    aria-label={t("commodore.composerSettings.close")}
                    title={t("commodore.composerSettings.close")}
                    onClick={() => setOpen(false)}
                  >
                    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" /></svg>
                  </button>
                </div>
                <div className="commodore-composer-panel-body" role="tabpanel">
                  <div>
                    <ModelCoordinateList
                      roster={roster}
                      value={value}
                      fallback={fallback}
                      labels={labels}
                      ariaLabel={title}
                      guide={guide}
                      speed
                      onPick={onPick}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </PopupPortal>
    </>
  );
}
