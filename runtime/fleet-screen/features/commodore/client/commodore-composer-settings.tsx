import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { getConsoleAreaRect, getFixedOrigin } from "@fleet-console/ui/console-area";
import { getOwnerDocument, getOwnerWindow, PopupPortal, usePopupDismiss, usePopupLayerId } from "@fleet-console/ui/popup-layer";

import type { Translate } from "@fleet-console/i18n";
import type { CommodoreState } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { COMMANDER_PRESET } from "@fleet-console/protocol/features/objectives/shared/types";
import { useT as useConsoleT } from "../../../core/client/src/i18n/index.js";
import { modelCoordinateDisplay } from "../../ai-gateway/client/components/model-coordinate-picker.js";
import { isSavingGlobalSettingsField, setGlobalSettingsField, useDeviceDisplaySettingsStore } from "../../settings/client/global-settings-store.js";
import { requestModelsPage } from "./commodore-conversation-nav.js";
import { commanderByJudgment, commanderCoordinates, commanderValue, commodoreCoordinates, commodoreValue } from "./commodore-controls.js";
import { CommodoreJudgmentMark } from "./commodore-glyphs.js";
import { roleGuide } from "./commodore-intelligence.js";
import { useCommodoreList } from "./commodore-list.js";
import { ProviderMark, useRoutingPoolData } from "./commodore-routing-pool.js";
import { CommodoreAdvancedOptions, useCommodoreAdvancedToggles } from "./commodore-session-settings.js";
import { CoordinateList, JudgmentPoolSummary, launchLabels, useSlidingIndicator } from "./commodore-settings-card.js";
import { setCommodoreCommander, setCommodoreCoordinates, useCommodoreName, useCommodoreRoster, type useCommodore } from "./commodore-state.js";
import { CommodoreTheaters } from "./commodore-theater-tab.js";
import { prefersReducedMotion } from "./motion.js";
import type { CommodoreMessageKey } from "./i18n/index.js";

/**
 * 데스크톱 사령관 대화(메인·컴패니언·더 월드)의 입력 캡슐 안 오른쪽 설정 칩과 팝오버 — 사령관 모델 · 지휘관 모델 · 작전 구역 3개 칩이 선다.
 * 시스템 지침·자동 메모리·서브에이전트(고급)는 작전 구역 칸 아래에 선다. 칩을 누르면 칩에 매달린 팝오버가 입력창 위로 뜬다.
 * 열린 동안 칩 줄 자체가 탭 줄이 되어 ←/→ 로 칸을 옮긴다. 라우팅 풀은 모든 사령관 공통이라 칩으로 싣지 않고 모델 페이지에서 다룬다.
 * 값은 우측 「설정」 카드와 같은 사령관 상태를 읽고 쓰며, 칸 본문(모델 목록·지휘관 풀 요약)도 그 카드의 부품을 함께 쓴다.
 * 지휘관(목표) 대화·폰·TaskForce·Theater Inbox 입력창은 이 부품을 싣지 않는다.
 */

type T = Translate<CommodoreMessageKey>;
type CommodoreView = NonNullable<ReturnType<typeof useCommodore>["view"]>;
type Section = "commodore" | "commander" | "theaters";

const SECTIONS: readonly Section[] = ["commodore", "commander", "theaters"];
/** 칩 줄 표시 선호의 전역 설정 필드 — 서버 전역 설정의 한 boolean이다. */
const CHIPS_EXPANDED_FIELD = "commodoreComposerChipsExpanded" as const;

/** 열림·칸 전환·높이 흐름의 이징(--ease-spring)과 닫힘·페이드 이징(--ease-glide). */
const OPEN_EASE = "cubic-bezier(0.16, 1, 0.3, 1)";
const CLOSE_EASE = "cubic-bezier(0.4, 0.14, 0.2, 1)";
const MOTION_MS = { open: 340, openFade: 180, openContent: 360, section: 420, sectionContent: 360, content: 360, close: 200 } as const;
/** 접힌 요약 ↔ 펼친 줄의 폭 흐름 — 한 상자 안에서 겹쳐 둔 두 모습이 서로 자리를 바꾼다. */
const CHIPS_MORPH_MS = 240;
type HeightChange = "section" | "content";

interface SettingsPopoverPlacement {
  readonly left: number;
  readonly width: number;
  readonly bottom: number;
  readonly maxHeight: number;
  readonly nub: number;
}

const POPOVER_MAX_WIDTH = 520;
const POPOVER_MAX_HEIGHT = 480;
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
  const maxHeight = Math.min(POPOVER_MAX_HEIGHT, Math.max(120, edge - minTop));
  const nub = Math.max(POPOVER_NUB_EDGE, Math.min(width - POPOVER_NUB_EDGE, cx - left));
  return { left, width, bottom: area.height - edge, maxHeight, nub };
}

/* ── 칩 줄 + 칩 앵커 팝오버 ── */

export function CommodoreComposerSettings({ t, commodoreId, view, disabled = false, onFail, onClear, onOpenChange }: {
  readonly t: T;
  readonly commodoreId: string;
  readonly view: CommodoreView;
  readonly disabled?: boolean;
  readonly onFail: (error: unknown) => void;
  readonly onClear: () => void;
  readonly onOpenChange?: (open: boolean) => void;
}) {
  const ct = useConsoleT();
  const { state, defaults } = view;
  const [open, setOpen] = useState<Section | null>(null);
  const [closing, setClosing] = useState(false);
  const [placement, setPlacement] = useState<SettingsPopoverPlacement | null>(null);
  const [popoverSlide, setPopoverSlide] = useState(false);
  /** Esc로 닫고 칩에 초점이 돌아온 순간의 이름표 말풍선을 한 번만 눌러 둔다. */
  const [tipMuted, setTipMuted] = useState(false);
  /** 저장이 끝나기 전에 누른 마지막 토글 목표 — 화면은 이 목표를 즉시 따르고, 저장은 직렬로 한 번 더 나간다. */
  const [chipsIntent, setChipsIntent] = useState<boolean | null>(null);
  const chipsRef = useRef<HTMLDivElement | null>(null);
  const switchRef = useRef<HTMLDivElement | null>(null);
  const chipsMorphRef = useRef<Animation | null>(null);
  const summaryRef = useRef<HTMLButtonElement | null>(null);
  const unfoldRef = useRef<HTMLButtonElement | null>(null);
  /** 명시적 접기/펼치기 액션만 초점을 옮긴다 — 마운트·새로고침·창 전환은 건드리지 않는다. */
  const toggleFocusRef = useRef<"unfold" | "summary" | null>(null);
  /** 저장 중에 눌린 마지막 목표 — 그 필드의 저장이 끝난 뒤 한 번 더 저장한다. */
  const pendingChipsExpandedRef = useRef<boolean | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const chipRefs = useRef(new Map<Section, HTMLButtonElement>());
  const layerId = usePopupLayerId();
  const panelId = useId();
  const titleId = useId();
  const settingsStore = useDeviceDisplaySettingsStore();
  const chipsExpanded = chipsIntent ?? settingsStore.state?.commodoreComposerChipsExpanded === true;
  const name = useCommodoreName(commodoreId, t);
  const theaterCount = useCommodoreList().find((row) => row.commodoreId === commodoreId)?.theaters.length ?? 0;
  const agentRoster = useCommodoreRoster("agent");
  const launchRoster = useCommodoreRoster("launch");
  const pool = useRoutingPoolData(launchRoster, t);
  const labels = launchLabels(t);

  const chipIndicator = useSlidingIndicator(chipsRef, open !== null && !closing ? `[data-section="${open}"]` : null, `${open ?? ""}:${commodoreDisplayKey(state)}:${theaterCount}`);

  // 접힌 요약과 펼친 줄을 한 상자에 겹쳐 두고 폭만 흐르게 한다 — 조건부 교체 없이 전환해 초점이 DOM에서 사라지지 않는다.
  useLayoutEffect(() => {
    const wrapper = switchRef.current;
    if (!wrapper) return;
    const active = chipsToggleContent(wrapper, chipsExpanded);
    if (!active) return;
    const from = wrapper.getBoundingClientRect().width;
    const target = active.getBoundingClientRect().width;
    const running = chipsMorphRef.current;
    chipsMorphRef.current = null;
    running?.cancel();
    wrapper.classList.remove("is-morphing");
    if (!(target > 0)) return;
    wrapper.style.width = `${target}px`;
    if (from <= 0 || prefersReducedMotion() || typeof wrapper.animate !== "function" || Math.abs(from - target) < 1) return;
    // 폭이 흐르는 동안만 넘치는 쪽을 자른다. 끝나면 overflow를 풀어 말풍선이 클리핑되지 않는다.
    wrapper.classList.add("is-morphing");
    const anim = wrapper.animate([{ width: `${from}px` }, { width: `${target}px` }], { duration: CHIPS_MORPH_MS, easing: OPEN_EASE });
    chipsMorphRef.current = anim;
    const settle = () => {
      if (chipsMorphRef.current !== anim) return;
      chipsMorphRef.current = null;
      wrapper.classList.remove("is-morphing");
      const settled = chipsToggleContent(wrapper, chipsExpanded)?.getBoundingClientRect().width ?? 0;
      if (settled > 0) wrapper.style.width = `${settled}px`;
    };
    anim.onfinish = settle;
    anim.oncancel = settle;
  }, [chipsExpanded]);

  // 같은 모습 안에서 내용(모델명·구역 수·테마 폭)이 바뀌면 상자 폭도 따라간다 — 흐름 중에는 건드리지 않는다.
  useLayoutEffect(() => {
    const wrapper = switchRef.current;
    if (!wrapper || typeof ResizeObserver === "undefined") return;
    const active = chipsToggleContent(wrapper, chipsExpanded);
    if (!active) return;
    const observer = new ResizeObserver(() => {
      if (chipsMorphRef.current) return;
      const width = active.getBoundingClientRect().width;
      if (width > 0) wrapper.style.width = `${width}px`;
    });
    observer.observe(active);
    return () => observer.disconnect();
  }, [chipsExpanded]);

  useEffect(() => {
    onOpenChange?.(open !== null && !closing);
  }, [open, closing, onOpenChange]);

  // 칸 높이의 흐름 — 칸 전환(420ms)·내용 변화(360ms) 때 마지막 자연 높이에서 새 자연 높이로 흐르고, 끝나면 height:auto 로 돌아간다.
  const motion = useRef<{ anim: Animation | null; natural: number; section: Section | null }>({ anim: null, natural: 0, section: null });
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
  }, []);

  const syncPlacement = useCallback((section: Section) => {
    const chips = chipsRef.current;
    const chip = chipRefs.current.get(section);
    if (!chips || !chip) return;
    setPlacement(placeSettingsPopover(chips, chip, panelRef.current));
  }, []);

  // 열려 있는 동안 창 크기·대화 폭·칩 너비 변화에 맞춰 팝오버 위치와 꼬리를 따라잡는다.
  useLayoutEffect(() => {
    if (open === null) { setPlacement(null); return; }
    syncPlacement(open);
    let frame = 0;
    let last = "";
    const track = () => {
      const chips = chipsRef.current;
      const chip = chipRefs.current.get(open);
      if (chips && chip) {
        const next = placeSettingsPopover(chips, chip, panelRef.current);
        const key = `${next.left},${next.width},${next.bottom},${next.maxHeight},${next.nub}`;
        if (key !== last) {
          last = key;
          setPlacement(next);
        }
      }
      frame = window.requestAnimationFrame(track);
    };
    frame = window.requestAnimationFrame(track);
    return () => window.cancelAnimationFrame(frame);
  }, [open, syncPlacement]);

  const close = useCallback((refocus: boolean) => {
    if (open === null || closingRef.current) return;
    if (refocus) {
      const targetChip = chipRefs.current.get(open);
      if (targetChip) {
        getOwnerWindow(targetChip)?.focus?.();
        targetChip.focus({ preventScroll: true });
      }
    }
    const panel = panelRef.current;
    if (!panel || prefersReducedMotion() || typeof panel.animate !== "function") {
      motion.current.anim?.cancel();
      motion.current.anim = null;
      panel?.classList.remove("is-flowing");
      setPopoverSlide(false);
      setOpen(null);
      return;
    }
    const m = motion.current;
    m.anim?.cancel();
    closingRef.current = true;
    setClosing(true);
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
    };
  }, [open]);

  /**
   * 칩 줄 표시 선호 저장 — 저장 중이면 마지막 목표만 남겨 두고 그 필드의 저장이 끝난 뒤 한 번 더 보낸다.
   * 화면은 누른 목표를 즉시 따르므로 빠른 연속 토글(펼침→접기, 접기→펼침)도 조용히 버려지지 않는다.
   */
  const requestChipsExpanded = (next: boolean) => {
    setChipsIntent(next);
    pendingChipsExpandedRef.current = next;
    if (isSavingGlobalSettingsField(CHIPS_EXPANDED_FIELD)) return;
    pendingChipsExpandedRef.current = null;
    void setGlobalSettingsField(CHIPS_EXPANDED_FIELD, next);
  };

  // 닫히는 중에 칩을 다시 누르면 닫힘을 멈추고 지금 보이는 상태에서 그 칸으로 다시 연다.
  const reopen = (section: Section) => {
    if (closingRef.current) {
      motion.current.anim?.cancel();
      motion.current.anim = null;
      closingRef.current = false;
      setClosing(false);
      setPopoverSlide(open !== null && open !== section);
    }
    setOpen(section);
  };

  const toggle = (section: Section) => {
    if (closingRef.current) { reopen(section); return; }
    if (open === section) { close(false); return; }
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
  }, [open, flowHeight]);

  // 명시적 토글에서만 초점을 옮긴다 — 전환으로 사라지는 단추 대신 새로 선 단추로.
  // 마운트·새로고침·창 전환은 이 플래그를 세우지 않으므로 초점을 뺏지 않는다.
  useLayoutEffect(() => {
    const target = toggleFocusRef.current;
    if (target === null) return;
    if (target === "unfold" ? !chipsExpanded : chipsExpanded) return;
    toggleFocusRef.current = null;
    (target === "unfold" ? unfoldRef.current : summaryRef.current)?.focus({ preventScroll: true });
  }, [chipsExpanded]);

  // 저장 중 눌린 마지막 목표는 그 필드의 저장이 끝난 뒤 보낸다 — 두 번째 토글이 조용히 버려지지 않는다.
  useEffect(() => {
    if (isSavingGlobalSettingsField(CHIPS_EXPANDED_FIELD) || pendingChipsExpandedRef.current === null) return;
    const next = pendingChipsExpandedRef.current;
    pendingChipsExpandedRef.current = null;
    // 그 사이 서버가 같은 값으로 끝났으면(펼침→접기→펼침) 다시 보내지 않는다.
    if (settingsStore.state?.commodoreComposerChipsExpanded === next) return;
    void setGlobalSettingsField(CHIPS_EXPANDED_FIELD, next);
  }, [settingsStore.savingFields]);

  // 저장이 끝나면 화면은 서버가 확정한 값(실패 시 되돌림)을 따른다 — 낙관 목표를 거둔다.
  useEffect(() => {
    if (chipsIntent === null) return;
    if (isSavingGlobalSettingsField(CHIPS_EXPANDED_FIELD) || pendingChipsExpandedRef.current !== null) return;
    setChipsIntent(null);
  }, [chipsIntent, settingsStore.savingFields]);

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
        // 칸이 연 미전환 body 포털(예: 좌표 메뉴) 안의 누름도 열어 둔다.
        if (target?.closest?.("[aria-modal='true'], .fc-coord-menu, .fc-select__popup, [role='menu'], [role='listbox'], [role='dialog']")) return;
        close(false);
        return;
      }
      if (reason === "escape") {
        if (target?.closest?.("[aria-modal='true'], .quota-popover, .fc-coord-menu, [role='menu']")) return;
        setTipMuted(true);
        close(true);
      }
    },
  });

  // 사령관이 바뀌거나 입력이 잠기면 즉시 닫는다.
  const dismiss = () => {
    motion.current.anim?.cancel();
    motion.current.anim = null;
    panelRef.current?.classList.remove("is-flowing");
    closingRef.current = false;
    setClosing(false);
    setPopoverSlide(false);
    setOpen(null);
    toggleFocusRef.current = null;
  };
  useEffect(dismiss, [commodoreId]);
  useEffect(() => { if (disabled) dismiss(); }, [disabled]);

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
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const at = SECTIONS.indexOf(open);
    const nextIndex = event.key === "Home" ? 0 : event.key === "End" ? SECTIONS.length - 1 : (at + (event.key === "ArrowRight" ? 1 : SECTIONS.length - 1)) % SECTIONS.length;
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

  const act = (work: () => Promise<void>) => { onClear(); void work().catch(onFail); };
  const commodoreDisplay = modelCoordinateDisplay(agentRoster, commodoreValue(state), defaults, labels);
  const judgment = commanderByJudgment(state);
  const commanderDisplay = modelCoordinateDisplay(launchRoster, commanderValue(state), COMMANDER_PRESET, labels);
  const commanderWord = judgment ? t("commodore.settings.commanderJudgment") : commanderDisplay.words.model;
  // 접힌 단추의 경고 점 — 라우팅 풀을 쓸 수 없거나, 도는 모델이 꺼졌거나 공급자가 사라졌을 때만.
  const chipsWarning = commodoreDisplay.off || commanderDisplay.off || pool.unavailable || (pool.entries.length > 0 && pool.usableCount === 0);
  const commodoreGuide = roleGuide("overseer", pool.thresholds);
  const commanderGuide = roleGuide("lead", pool.thresholds);
  // 라우팅 풀은 모든 사령관 공통 — 칩 줄에 칸이 없으므로 「모델에서 담기」는 창을 닫고 모델 페이지로 보낸다.
  const openPool = () => { close(false); requestModelsPage("pool"); };
  const tabLabel = (section: Section) => section === "commodore" ? t("commodore.settings.model")
    : section === "commander" ? t("commodore.settings.commander")
      : ct("theaterInbox.theaters.page");
  const chip = (section: Section, aria: string, tip: string, body: ReactNode) => (
    <button
      ref={(element) => { if (element) chipRefs.current.set(section, element); else chipRefs.current.delete(section); }}
      type="button"
      data-section={section}
      data-tip={tip}
      className="commodore-composer-chip"
      aria-expanded={open === section && !closing}
      aria-controls={open === section ? panelId : undefined}
      aria-label={aria}
      disabled={disabled}
      onClick={() => toggle(section)}
    >{body}</button>
  );

  return (
    <>
      <div ref={switchRef} className={`commodore-composer-chips-switch${chipsExpanded ? " is-expanded" : ""}`}>
        <button
          ref={summaryRef}
          type="button"
          className="commodore-composer-chips-fold"
          aria-label={t("commodore.composerSettings.expandChipsAria", { commodore: commodoreDisplay.title, commander: judgment ? commanderWord : commanderDisplay.title, theaters: theaterCount })}
          aria-expanded={chipsExpanded}
          data-tip={tipMuted ? undefined : t("commodore.composerSettings.expandChips")}
          disabled={disabled}
          inert={chipsExpanded}
          onClick={() => { setTipMuted(false); toggleFocusRef.current = "unfold"; requestChipsExpanded(true); }}
        >
          <span className="commodore-composer-chips-duo" aria-hidden="true">
            <ProviderMark provider={commodoreDisplay.provider} />
            {judgment ? <CommodoreJudgmentMark /> : <ProviderMark provider={commanderDisplay.provider} />}
          </span>
          <svg className="commodore-composer-chip-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4.5h4l1.2 1.4h5.8v6.6h-11z" /></svg>
          <span className="commodore-composer-chip-count">{theaterCount}</span>
          <svg className="commodore-composer-chips-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M7.5 2.5 4 6l3.5 3.5" /></svg>
          {chipsWarning ? <span className="commodore-composer-chips-warn" aria-hidden="true" /> : null}
        </button>
        <div className="commodore-composer-chips-expanded" inert={!chipsExpanded}>
          <button
            ref={unfoldRef}
            type="button"
            className="commodore-composer-chips-unfold"
            aria-label={t("commodore.composerSettings.collapseChips")}
            data-tip={tipMuted ? undefined : t("commodore.composerSettings.collapseChips")}
            disabled={disabled}
            onClick={() => { setTipMuted(false); toggleFocusRef.current = "summary"; close(false); requestChipsExpanded(false); }}
          >
            <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 2.5 8 6 4.5 9.5" /></svg>
          </button>
          <div ref={chipsRef} className={`commodore-composer-chips${open !== null && !closing ? " is-open" : ""}${tipMuted ? " is-tip-muted" : ""}`} role="group" aria-label={t("commodore.composerSettings.region", { name })} onKeyDown={onChipKeyDown}>
            <span
              className={`commodore-composer-chip-ind${open !== null && !closing ? " is-open" : ""}${chipIndicator?.placed ? " is-placed" : ""}`}
              style={chipIndicator ? { left: chipIndicator.left, width: chipIndicator.width } : undefined}
              aria-hidden="true"
            />
            {chip("commodore", `${t("commodore.settings.model")}: ${commodoreDisplay.title}`, t("commodore.composerSettings.commodoreChip"), (
              <CoordinateWords display={commodoreDisplay} roleLabel={t("commodore.composerSettings.commodoreShort")} />
            ))}
            {chip("commander", `${t("commodore.settings.commander")}: ${judgment ? commanderWord : commanderDisplay.title}`, t("commodore.composerSettings.commanderChip"), judgment ? (
              <>
                <CommodoreJudgmentMark />
                <span className="commodore-composer-chip-role" aria-hidden="true">{t("commodore.composerSettings.commanderShort")}</span>
                <span className="commodore-composer-chip-value">{commanderWord}</span>
              </>
            ) : (
              <CoordinateWords display={commanderDisplay} roleLabel={t("commodore.composerSettings.commanderShort")} />
            ))}
            {chip("theaters", `${ct("theaterInbox.theaters.page")} ${theaterCount}`, ct("theaterInbox.theaters.page"), (
              <>
                <svg className="commodore-composer-chip-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4.5h4l1.2 1.4h5.8v6.6h-11z" /></svg>
                <span className="commodore-composer-chip-count">{theaterCount}</span>
              </>
            ))}
          </div>
        </div>
      </div>
      <PopupPortal open={open !== null} layerId={layerId} mode="modal">
        {open !== null ? (
          <div
            ref={panelRef}
            id={panelId}
            className={`commodore-settings-popover${popoverSlide ? " is-placed" : ""}${closing ? " is-closing" : ""}`}
            role="dialog"
            aria-labelledby={titleId}
            onKeyDown={onPanelKeyDown}
            style={placement === null ? { visibility: "hidden" } : {
              left: placement.left,
              width: placement.width,
              bottom: placement.bottom,
              maxHeight: placement.maxHeight,
              transformOrigin: `${placement.nub}px calc(100% + ${POPOVER_GAP}px)`,
            }}
          >
          <div className="commodore-settings-popover-clip">
            <div className="commodore-settings-popover-head">
              <div className="commodore-settings-popover-title">
                <span key={open} className="commodore-settings-popover-title-in">
                  <strong id={titleId}>{tabLabel(open)}</strong>
                  <span className="commodore-settings-popover-scope"><b>{name}</b> · {t("commodore.composerSettings.scope")}</span>
                </span>
              </div>
              <button type="button" className="commodore-composer-panel-close" aria-label={t("commodore.composerSettings.close")} title={t("commodore.composerSettings.close")} onClick={() => close(true)}>
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" /></svg>
              </button>
            </div>
            <div className="commodore-composer-panel-body" role="tabpanel"><div key={open}>
              {open === "commodore" ? (
                <CoordinateList
                  t={t}
                  roster={agentRoster}
                  value={commodoreValue(state)}
                  fallback={defaults}
                  labels={labels}
                  ariaLabel={t("commodore.drawer.modelAria")}
                  guide={commodoreGuide}
                  onPick={(next) => act(() => setCommodoreCoordinates(commodoreId, commodoreCoordinates(state, defaults, next)))}
                />
              ) : null}
              {open === "commander" ? (
                <CoordinateList
                  t={t}
                  roster={launchRoster}
                  value={commanderValue(state)}
                  fallback={COMMANDER_PRESET}
                  labels={labels}
                  ariaLabel={t("commodore.settings.commanderAria")}
                  judgment={{ active: judgment, onPick: () => act(() => setCommodoreCommander(commodoreId, null)) }}
                  judgmentSummary={commanderGuide ? <JudgmentPoolSummary t={t} pool={pool} guide={commanderGuide} onOpenPool={openPool} /> : null}
                  guide={commanderGuide}
                  autoEffort
                  onPick={(next) => act(() => setCommodoreCommander(commodoreId, commanderCoordinates(state, next)))}
                />
              ) : null}
              {open === "theaters" ? (
                <>
                  <div className="commodore-composer-panel-theaters"><CommodoreTheaters commodoreId={commodoreId} /></div>
                  <div className="commodore-composer-panel-split" role="separator" />
                  <div className="commodore-composer-panel-advanced"><AdvancedPanel key={commodoreId} t={t} commodoreId={commodoreId} state={state} /></div>
                </>
              ) : null}
            </div></div>
          </div>
          <span
            className="commodore-settings-popover-nub"
            style={placement ? { left: placement.nub } : undefined}
            aria-hidden="true"
          />
          </div>
        ) : null}
      </PopupPortal>
    </>
  );
}

/** 작전 구역 칸 아래의 고급 옵션 — 칸을 열 때만 서버 설정을 읽는다(칩 줄이 서는 것만으로는 읽지 않는다). */
function AdvancedPanel({ t, commodoreId, state }: { readonly t: T; readonly commodoreId: string; readonly state: CommodoreState }) {
  const toggles = useCommodoreAdvancedToggles(commodoreId);
  return <CommodoreAdvancedOptions t={t} commodoreId={commodoreId} state={state} toggles={toggles} />;
}

function commodoreDisplayKey(state: CommodoreView["state"]): string {
  const speed = state.speed ?? (state.fast === true ? "fast" : state.fast === false ? "standard" : "");
  return `${state.model ?? ""}:${state.effort ?? ""}:${speed}:${state.commanderModel ?? ""}:${state.commanderEffort ?? ""}`;
}

/** 칩의 좌표 낱말 — 글리프·모델·강도는 늘 보이고, 좁은 칩 줄에서는 역할 글자가 같은 공급자 글리프들을 구분한다. */
function CoordinateWords({ display, roleLabel }: { readonly display: ReturnType<typeof modelCoordinateDisplay>; readonly roleLabel: string }) {
  return (
    <>
      {display.struck && display.removedProvider ? <span className="fc-coord-provider-name">{display.removedProvider}</span> : <ProviderMark provider={display.provider} />}
      <span className="commodore-composer-chip-role" aria-hidden="true">{roleLabel}</span>
      <span className={`commodore-composer-chip-value fc-coord-trigger-model${display.struck ? " is-off" : ""}`}>{display.words.model}</span>
      {display.words.effort ? <><span className="fc-coord-trigger-dot" aria-hidden="true">·</span><span className="fc-coord-trigger-effort">{display.words.effort}</span></> : null}
      {display.badge ? <span className="fc-coord-trigger-badge">{display.badge}</span> : null}
    </>
  );
}

/** 지금 보여야 할 칩 줄 모습 — 접힌 요약 또는 펼친 줄. */
function chipsToggleContent(wrapper: HTMLElement, expanded: boolean): HTMLElement | null {
  return wrapper.querySelector<HTMLElement>(expanded ? ".commodore-composer-chips-expanded" : ".commodore-composer-chips-fold");
}

/** 열린 창 안에서 Tab이 도는 조작들 — 보이지 않는(display:none·숨은) 조작은 뺀다. */
function focusableIn(panel: HTMLElement | null): HTMLElement[] {
  if (!panel) return [];
  const selector = "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";
  return Array.from(panel.querySelectorAll<HTMLElement>(selector)).filter((node) => node.getClientRects().length > 0);
}
