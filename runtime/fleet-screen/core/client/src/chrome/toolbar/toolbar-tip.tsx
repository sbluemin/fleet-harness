import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { getConsoleAreaElement, getConsoleAreaRect, subscribeConsoleAreaResize } from "@fleet-console/ui/console-area";
import { PopupPortal, usePopupDismiss, usePopupLayerId } from "@fleet-console/ui/popup-layer";

/**
 * 도구 말풍선 — 도구 줄(대화 중심 화면의 패널 머리 도구 탭 등)의 모든 칸이 쓰는 한 장. 칸마다 말풍선을 들지 않고
 * 줄의 루트가 겨눔·포커스를 위임받아, 겨눈 칸의 이름을 한 장의 말풍선에 싣는다. 그래서 레일 도구와
 * 플러그인이 둔 항목이 같은 모양·같은 지연·같은 모션으로 말한다.
 *
 * - 이름은 `data-tip` → (칸이 든 네이티브 title) → aria-label 순으로 읽는다. 네이티브 title은 말풍선이
 *   보는 즉시 걷어 보관한다 — 남겨 두면 브라우저 말풍선이 한 번 더 뜬다. 플러그인은 코드를 고치지 않아도
 *   title이나 aria-label만으로 이 말풍선을 입는다.
 * - 칸 가운데에 서되 뷰포트 끝에서는
 *   안으로 밀려 들어오고, 꼬리는 칸을 계속 가리킨다.
 * - 메뉴가 열린 칸(aria-expanded="true")과 누른 직후의 칸은 말하지 않는다 — 누른 칸은 포인터가 떠날 때까지.
 * - 칸 안의 메뉴·대화상자(도움말 메뉴, 원격 패널)는 대상이 아니다.
 */

const SHOW_DELAY_MS = 180;
/** 이웃 칸으로 건너가는 사이의 틈 — 이 안에 다음 칸을 겨누면 지연 없이 바로 옮겨 말한다. */
const HANDOFF_GRACE_MS = 300;
const TIP_GAP = 10;
const VIEWPORT_MARGIN = 8;
const ARROW_INSET = 12;

// 캡션 동작(.fleet-caption-action) — 도구 캡슐 맨 앞의 지구본처럼 도구 줄에 선 캡션 버튼도 같은 말풍선으로 말한다.
// 캡션 자리의 CSS 이름표(.fleet-caption-tip)는 도구 줄 안에서 걷힌다(conversation.css).
// `[data-toolbar-tip]`는 칸 클래스가 없는 자리(우측 사이드바 컴팩트 명단 줄)가 같은 말풍선을 입는 표식이다.
const ITEM_SELECTOR = ".right-rail-ico, .command-band-button, .fleet-caption-action, [data-toolbar-tip]";
/** 캡션 동작을 감싼 자리 — disabled 버튼은 겨눔을 받지 않을 수 있어 자리가 대신 받는다(닫힌 문도 까닭을 말한다). */
const CAPTION_SLOT_SELECTOR = ".fleet-caption-slot";
const POPUP_SELECTOR = '[role="menu"], [role="dialog"], [role="alertdialog"], [role="listbox"]';
const STASHED_TITLE = "data-toolbar-tip-title";

type Placement = "below" | "above";

interface TipState {
  readonly target: HTMLElement;
  readonly text: string;
  readonly placement: Placement;
}

/**
 * 프로그램이 포커스를 되돌려 놓는 칸. 단축키로 크롬을 숨기며 포커스를 옮긴 것은 사람이 그 칸을 겨눈 것이 아니다 —
 * 직전 입력이 키보드라 `:focus-visible`이 서도 말풍선은 띄우지 않는다. 띄우면 포커스가 머무는 내내 남아
 * 네이티브 뷰와 겹치고, 뷰가 물러선 채 멈춘 화면처럼 보인다.
 */
let quietFocusTarget: HTMLElement | null = null;

/** 말풍선 없이 도구모음 칸에 포커스를 놓는다. focusin은 focus() 안에서 동기로 오므로 그동안만 표식을 든다. */
export function focusToolbarItemQuietly(item: HTMLElement): void {
  quietFocusTarget = item;
  try {
    item.focus({ preventScroll: true });
  } finally {
    quietFocusTarget = null;
  }
}

function toolbarItemOf(node: EventTarget | null, root: HTMLElement): HTMLElement | null {
  if (!(node instanceof Element)) return null;
  const item = node.closest<HTMLElement>(ITEM_SELECTOR)
    ?? node.closest(CAPTION_SLOT_SELECTOR)?.querySelector<HTMLElement>(":scope > .fleet-caption-action")
    ?? null;
  if (item === null || !root.contains(item)) return null;
  if (item.getAttribute("role")?.startsWith("menuitem")) return null;
  const popup = item.closest(POPUP_SELECTOR);
  if (popup !== null && root.contains(popup)) return null;
  return item;
}

/** 칸의 네이티브 title을 걷어 보관한다 — 말풍선은 한 장이어야 한다. */
function stashTitle(element: Element, root: HTMLElement): void {
  if (!(element instanceof HTMLElement) || !element.hasAttribute("title")) return;
  if (toolbarItemOf(element, root) !== element) return;
  element.setAttribute(STASHED_TITLE, element.getAttribute("title") ?? "");
  element.removeAttribute("title");
}

function tipTextOf(item: HTMLElement): string {
  return item.dataset.tip || item.getAttribute(STASHED_TITLE) || item.getAttribute("aria-label") || "";
}

export function ToolbarTipLayer({ rootRef }: { readonly rootRef: RefObject<HTMLElement | null> }) {
  const tipId = useId();
  const layerId = usePopupLayerId();
  const tipRef = useRef<HTMLSpanElement>(null);
  const dismissTipRef = useRef<(suppressCurrent: boolean) => void>(() => undefined);
  const [tip, setTip] = useState<TipState | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const root = rootRef.current;
    if (root === null) return;

    // 네이티브 title은 보이는 즉시 걷는다 — 겨누는 순간에 걷으면 브라우저가 이미 말풍선을 예약했을 수 있다.
    for (const element of root.querySelectorAll("[title]")) stashTitle(element, root);
    const titleObserver = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes") stashTitle(record.target as Element, root);
        else for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue;
          stashTitle(node, root);
          for (const element of node.querySelectorAll("[title]")) stashTitle(element, root);
        }
      }
    });
    titleObserver.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["title"] });

    let showTimer: number | null = null;
    let hovered: HTMLElement | null = null;
    let suppressed: HTMLElement | null = null;
    let shownFor: HTMLElement | null = null;
    let hiddenAt = 0;
    let describedBy: HTMLElement | null = null;
    let targetObserver: MutationObserver | null = null;

    const clearTimer = () => {
      if (showTimer === null) return;
      window.clearTimeout(showTimer);
      showTimer = null;
    };
    const releaseTarget = () => {
      targetObserver?.disconnect();
      targetObserver = null;
      describedBy?.removeAttribute("aria-describedby");
      describedBy = null;
    };
    const hide = () => {
      clearTimer();
      if (shownFor !== null) hiddenAt = performance.now();
      shownFor = null;
      releaseTarget();
      setVisible(false);
    };
    const show = (item: HTMLElement) => {
      const text = tipTextOf(item);
      if (text === "" || item.getAttribute("aria-expanded") === "true" || !item.isConnected || item.getClientRects().length === 0) {
        hide();
        return;
      }
      releaseTarget();
      shownFor = item;
      // 접근 이름과 다른 말(단축키 안내)을 할 때만 설명으로 잇는다. 같은 말을 두 번 읽히지 않게.
      if (text !== item.getAttribute("aria-label") && !item.hasAttribute("aria-describedby")) {
        item.setAttribute("aria-describedby", tipId);
        describedBy = item;
      }
      // 칸의 이름이 바뀌면(업데이트 표식·원격 이름) 말풍선도 따라 바뀌고, 메뉴가 열리면 물러난다.
      targetObserver = new MutationObserver(() => {
        if (shownFor !== item) return;
        if (item.getAttribute("aria-expanded") === "true" || !item.isConnected) { hide(); return; }
        setTip((current) => current?.target === item ? { ...current, text: tipTextOf(item) } : current);
      });
      targetObserver.observe(item, { attributes: true, attributeFilter: ["data-tip", STASHED_TITLE, "aria-label", "aria-expanded"] });
      setTip({ target: item, text, placement: "below" });
      setVisible(true);
    };
    const request = (item: HTMLElement) => {
      clearTimer();
      if (item === suppressed) return;
      if (shownFor !== null || performance.now() - hiddenAt < HANDOFF_GRACE_MS) { show(item); return; }
      showTimer = window.setTimeout(() => {
        showTimer = null;
        show(item);
      }, SHOW_DELAY_MS);
    };

    const onPointerOver = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const item = toolbarItemOf(event.target, root);
      if (item === hovered) return;
      hovered = item;
      if (suppressed !== null && suppressed !== item) suppressed = null;
      if (item === null) { hide(); return; }
      request(item);
    };
    const onPointerOut = (event: PointerEvent) => {
      if (toolbarItemOf(event.relatedTarget, root) !== null) return;
      hovered = null;
      suppressed = null;
      hide();
    };
    // 도구모음 노드가 자리를 옮기면 포인터 밑의 칸이 통째로 사라져 pointerout이 오지 않는다 —
    // 도구모음 밖을 겨누는 순간 기억한 칸과 누른 칸을 잊는다. 잊지 않으면 새 자리의 같은 칸이 말하지 않는다.
    const onWindowPointerOver = (event: PointerEvent) => {
      if (event.target instanceof Node && root.contains(event.target)) return;
      if (hovered === null && suppressed === null && shownFor === null && showTimer === null) return;
      hovered = null;
      suppressed = null;
      hide();
    };
    const onPointerDown = (event: PointerEvent) => {
      suppressed = toolbarItemOf(event.target, root);
      hiddenAt = 0;
      hide();
    };
    const onFocusIn = (event: FocusEvent) => {
      const item = toolbarItemOf(event.target, root);
      // 포커스는 칸 자신이거나 칸 안의 조작(컴팩트 명단 줄 안의 입력·원장 단추)일 수 있다 — 실제 포커스를 받은 요소가 키보드 포커스일 때 말한다.
      if (item === null || item === quietFocusTarget) return;
      const focused = event.target instanceof HTMLElement ? event.target : item;
      if (!focused.matches(":focus-visible")) return;
      request(item);
    };
    const onFocusOut = (event: FocusEvent) => {
      if (shownFor === null && showTimer === null) return;
      if (hovered !== null && hovered === shownFor) return;
      if (toolbarItemOf(event.relatedTarget, root) === null) hide();
    };
    dismissTipRef.current = (suppressCurrent) => {
      if (suppressCurrent && shownFor !== null) suppressed = shownFor;
      hide();
    };
    const onViewportChange = () => { if (shownFor !== null || showTimer !== null) hide(); };

    root.addEventListener("pointerover", onPointerOver);
    root.addEventListener("pointerout", onPointerOut);
    root.addEventListener("pointerdown", onPointerDown, true);
    root.addEventListener("focusin", onFocusIn);
    root.addEventListener("focusout", onFocusOut);
    window.addEventListener("pointerover", onWindowPointerOver, true);
    window.addEventListener("blur", onViewportChange);
    const unsubAreaResize = subscribeConsoleAreaResize(onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
    return () => {
      dismissTipRef.current = () => undefined;
      titleObserver.disconnect();
      clearTimer();
      releaseTarget();
      root.removeEventListener("pointerover", onPointerOver);
      root.removeEventListener("pointerout", onPointerOut);
      root.removeEventListener("pointerdown", onPointerDown, true);
      root.removeEventListener("focusin", onFocusIn);
      root.removeEventListener("focusout", onFocusOut);
      window.removeEventListener("pointerover", onWindowPointerOver, true);
      window.removeEventListener("blur", onViewportChange);
      unsubAreaResize();
      window.removeEventListener("scroll", onViewportChange, true);
    };
  }, [rootRef, tipId]);

  usePopupDismiss({
    open: visible,
    layerId,
    surfaceRef: tipRef,
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    onDismiss: (reason) => {
      dismissTipRef.current(reason === "escape");
    },
  });

  // 자리는 실측으로 정한다 — 말풍선의 폭은 말에 따라 달라진다.
  useLayoutEffect(() => {
    const element = tipRef.current;
    if (element === null || tip === null || !visible) return;
    const rect = tip.target.getBoundingClientRect();
    const area = getConsoleAreaRect();
    const inConsoleArea = getConsoleAreaElement()?.contains(element) === true;
    const originX = inConsoleArea ? area.left : 0;
    const originY = inConsoleArea ? area.top : 0;
    const minLeft = inConsoleArea ? VIEWPORT_MARGIN : area.left + VIEWPORT_MARGIN;
    const maxRight = inConsoleArea ? area.width - VIEWPORT_MARGIN : area.right - VIEWPORT_MARGIN;
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const center = (rect.left - originX) + rect.width / 2;
    const left = Math.max(minLeft, Math.min(center - width / 2, maxRight - width));
    const top = tip.placement === "below" ? (rect.bottom - originY) + TIP_GAP : (rect.top - originY) - TIP_GAP - height;
    const arrow = Math.max(ARROW_INSET, Math.min(center - left, width - ARROW_INSET));
    element.style.left = `${Math.round(left)}px`;
    element.style.top = `${Math.round(top)}px`;
    element.style.setProperty("--toolbar-tip-arrow-x", `${Math.round(arrow)}px`);
  }, [tip, visible]);

  return (
    <PopupPortal open={visible} layerId={layerId} mode="passive">
      <span
        ref={tipRef}
        id={tipId}
        className="console-toolbar-tip is-visible"
        data-placement={tip?.placement ?? "below"}
        role="tooltip"
      >
        {tip?.text}
      </span>
    </PopupPortal>
  );
}
