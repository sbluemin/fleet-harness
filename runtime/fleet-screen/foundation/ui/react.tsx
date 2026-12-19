import * as React from "react";
import {
  PopupPortal,
  getOwnerDocument,
  getOwnerWindow,
  type PopupDismissReason,
  usePopupDismiss,
  usePopupFocus,
  usePopupLayerId,
  usePopupViewportFit,
} from "./popup-layer.js";
import { getConsoleAreaElement, getConsoleAreaRect, subscribeConsoleAreaResize } from "./console-area.js";
export interface FeatureErrorBoundaryProps {
  readonly children: React.ReactNode;
  readonly fallback?: React.ReactNode;
  readonly onError?: (error: unknown) => void;
}


interface FeatureErrorBoundaryState {
  readonly hasError: boolean;
}


const DEFAULT_PLUGIN_ERROR_FALLBACK = <div className="fc-plugin-error">Plugin failed to render.</div>;


export { React };

export default React;


export class FeatureErrorBoundary extends React.Component<FeatureErrorBoundaryProps, FeatureErrorBoundaryState> {
  readonly state: FeatureErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): FeatureErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: unknown): void {
    this.props.onError?.(error);
  }

  render(): React.ReactNode {
    if (this.state.hasError) return this.props.fallback ?? DEFAULT_PLUGIN_ERROR_FALLBACK;
    return this.props.children;
  }
}


export interface SelectOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
}


export interface UseSelectOptions {
  readonly value: string;
  readonly options: readonly SelectOption[];
  readonly onChange: (next: string) => void;
  readonly disabled?: boolean;
  readonly id?: string;
  readonly compact?: boolean;
}


export interface UseSelectResult {
  readonly isOpen: boolean;
  readonly activeOptionId: string | undefined;
  readonly placement: "up" | "down";
  readonly rootRef: React.RefObject<HTMLDivElement | null>;
  readonly triggerRef: React.RefObject<HTMLButtonElement | null>;
  readonly popupRef: React.RefObject<HTMLUListElement | null>;
  readonly listboxId: string;
  readonly rootProps: {
    readonly ref: React.RefObject<HTMLDivElement | null>;
    readonly className: string;
  };
  readonly triggerProps: React.ButtonHTMLAttributes<HTMLButtonElement> & {
    readonly ref: React.RefObject<HTMLButtonElement | null>;
  };
  readonly listboxProps: React.HTMLAttributes<HTMLUListElement> & {
    readonly ref: React.RefObject<HTMLUListElement | null>;
    readonly style: React.CSSProperties;
    readonly "data-open": "true" | "false";
    readonly "data-placement": "up" | "down";
    /** 활성 행을 마지막으로 옮긴 입력. 키보드일 때만 활성 행이 포커스 링을 그린다(마우스는 hover 워시뿐). */
    readonly "data-nav": "keyboard" | "pointer";
  };
  readonly getOptionProps: (index: number) => React.LiHTMLAttributes<HTMLLIElement> & {
    readonly id: string;
    readonly "data-active": "true" | "false";
  };
}


export interface SelectProps extends UseSelectOptions {
  readonly label?: string;
  readonly compact?: boolean;
  readonly className?: string;
  readonly "aria-labelledby"?: string;
}


const POPUP_OFFSET_PX = 6;

const POPUP_MAX_HEIGHT_PX = 232;

const COMPACT_POPUP_MIN_WIDTH_PX = 160;

const VIEWPORT_MARGIN_PX = 8;

const TYPEAHEAD_MS = 500;


function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}


function enabledIndices(options: readonly SelectOption[]): readonly number[] {
  const indices: number[] = [];
  for (let index = 0; index < options.length; index += 1) {
    if (!options[index]?.disabled) indices.push(index);
  }
  return indices;
}


function computePopupStyle(
  trigger: Pick<DOMRect, "left" | "right" | "top" | "bottom" | "width">,
  placement: "up" | "down",
  compact: boolean,
  viewport: { readonly width: number; readonly height: number },
): React.CSSProperties {
  const margin = Math.max(0, VIEWPORT_MARGIN_PX);
  const viewportWidth = Math.max(0, viewport.width);
  const viewportHeight = Math.max(0, viewport.height);
  const maxWidth = Math.max(0, viewportWidth - 2 * margin);
  const triggerWidth = Math.max(0, trigger.width);
  const width = compact
    ? Math.min(Math.max(COMPACT_POPUP_MIN_WIDTH_PX, triggerWidth), maxWidth)
    : Math.min(triggerWidth, maxWidth);
  const rawLeft = compact ? trigger.right - width : trigger.left;
  const left = clamp(rawLeft, margin, Math.max(margin, viewportWidth - width - margin));
  return placement === "down"
    ? {
        position: "fixed",
        left,
        width,
        top: Math.max(0, trigger.bottom + POPUP_OFFSET_PX),
      }
    : {
        position: "fixed",
        left,
        width,
        bottom: Math.max(0, viewportHeight - trigger.top + POPUP_OFFSET_PX),
      };
}


function resolvePlacement(trigger: Pick<DOMRect, "top" | "bottom">, viewportHeight: number): "up" | "down" {
  const spaceBelow = viewportHeight - trigger.bottom - POPUP_OFFSET_PX;
  const spaceAbove = trigger.top - POPUP_OFFSET_PX;
  return spaceBelow < POPUP_MAX_HEIGHT_PX && spaceAbove > spaceBelow ? "up" : "down";
}


/**
 * useSelect is the documented escape hatch for bespoke shells that need listbox
 * behavior without the default Select markup. It holds only instance-local state —
 * never module-scoped coordination.
 */
export function useSelect({
  value,
  options,
  onChange,
  disabled = false,
  id,
  compact = false,
}: UseSelectOptions): UseSelectResult {
  const reactId = React.useId();
  const listboxId = id ?? `fc-select-${reactId.replace(/:/g, "")}`;
  const optionIds = React.useMemo(
    () => options.map((option, index) => `${listboxId}-option-${index}-${option.value}`),
    [listboxId, options],
  );

  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const popupRef = React.useRef<HTMLUListElement | null>(null);

  const [isOpen, setIsOpen] = React.useState(false);
  const [activeIndex, setActiveIndex] = React.useState(-1);
  const [navigation, setNavigation] = React.useState<"keyboard" | "pointer">("pointer");
  const [placement, setPlacement] = React.useState<"up" | "down">("down");
  const [popupStyle, setPopupStyle] = React.useState<React.CSSProperties>({});
  const typeaheadRef = React.useRef("");
  const typeaheadTimerRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const enabled = React.useMemo(() => enabledIndices(options), [options]);

  const clearTypeahead = React.useCallback(() => {
    typeaheadRef.current = "";
    if (typeaheadTimerRef.current !== undefined) {
      clearTimeout(typeaheadTimerRef.current);
      typeaheadTimerRef.current = undefined;
    }
  }, []);

  const close = React.useCallback(() => {
    setIsOpen(false);
    setActiveIndex(-1);
    clearTypeahead();
  }, [clearTypeahead]);

  const commit = React.useCallback(
    (nextValue: string) => {
      onChange(nextValue);
      close();
      triggerRef.current?.focus();
    },
    [close, onChange],
  );

  const updatePopupPosition = React.useCallback(() => {
    const trigger = triggerRef.current;
    const win = getOwnerWindow(trigger);
    if (!trigger || !win) return;
    const rect = trigger.getBoundingClientRect();
    const areaEl = getConsoleAreaElement();
    const useArea = !areaEl || areaEl.ownerDocument === trigger.ownerDocument;
    const area = useArea
      ? getConsoleAreaRect(win)
      : { left: 0, top: 0, width: win.innerWidth, height: win.innerHeight };
    // `.console-area`가 fixed 기준 상자이므로 기준 상자의 원점(대부분 0,0)만큼 보정한다.
    const originX = areaEl && useArea ? area.left : 0;
    const originY = areaEl && useArea ? area.top : 0;
    const localTrigger = {
      left: rect.left - originX,
      right: rect.right - originX,
      top: rect.top - originY,
      bottom: rect.bottom - originY,
      width: rect.width,
    };
    const nextPlacement = resolvePlacement(localTrigger, area.height);
    setPlacement(nextPlacement);
    setPopupStyle(computePopupStyle(localTrigger, nextPlacement, compact, { width: area.width, height: area.height }));
  }, [compact]);

  const open = React.useCallback(
    (focusSelected = true) => {
      if (disabled || isOpen) return;
      setIsOpen(true);
      const selectedIndex = options.findIndex((option) => option.value === value && !option.disabled);
      if (focusSelected && selectedIndex >= 0) {
        setActiveIndex(selectedIndex);
      } else {
        setActiveIndex(enabled[0] ?? -1);
      }
    },
    [disabled, enabled, isOpen, options, value],
  );

  const move = React.useCallback(
    (direction: 1 | -1) => {
      if (!enabled.length) return;
      const currentPosition = enabled.indexOf(activeIndex);
      const base = currentPosition >= 0 ? currentPosition : direction > 0 ? -1 : 0;
      const next = enabled[(base + direction + enabled.length) % enabled.length];
      if (next !== undefined) setActiveIndex(next);
    },
    [activeIndex, enabled],
  );

  React.useLayoutEffect(() => {
    if (!isOpen) return;
    updatePopupPosition();
    const doc = getOwnerDocument(triggerRef.current);
    if (!doc) return;
    const unsubResize = subscribeConsoleAreaResize(updatePopupPosition);
    doc.addEventListener("scroll", updatePopupPosition, true);
    return () => {
      unsubResize();
      doc.removeEventListener("scroll", updatePopupPosition, true);
    };
  }, [isOpen, updatePopupPosition]);

  const anchorRefs = React.useMemo(() => [rootRef] as const, []);

  const dismissSelect = React.useCallback(
    (reason: PopupDismissReason) => {
      close();
      if (reason === "escape") {
        const trigger = triggerRef.current;
        getOwnerWindow(trigger)?.focus?.();
        trigger?.focus();
      }
    },
    [close],
  );

  // layerId를 생략해 감싸고 있는 대화상자·팝오버의 자식 층으로 등록한다(Escape·바깥 클릭 LIFO 보장).
  usePopupDismiss({
    open: isOpen,
    surfaceRef: popupRef,
    anchorRefs,
    outsidePolicy: "topmost",
    onDismiss: dismissSelect,
  });

  React.useEffect(() => {
    if (!isOpen) return;
    const triggerDoc = getOwnerDocument(triggerRef.current);
    const popupDoc = getOwnerDocument(popupRef.current);
    const docs: Document[] = [];
    if (popupDoc) docs.push(popupDoc);
    if (triggerDoc && triggerDoc !== popupDoc) docs.push(triggerDoc);
    if (docs.length === 0) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Tab") {
        close();
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setNavigation("keyboard");
        move(1);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setNavigation("keyboard");
        move(-1);
        return;
      }
      if (event.key === "Home") {
        event.preventDefault();
        setNavigation("keyboard");
        const first = enabled[0];
        if (first !== undefined) setActiveIndex(first);
        return;
      }
      if (event.key === "End") {
        event.preventDefault();
        setNavigation("keyboard");
        const last = enabled.at(-1);
        if (last !== undefined) setActiveIndex(last);
        return;
      }
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        event.stopPropagation();
        const option = options[activeIndex];
        if (option && !option.disabled) commit(option.value);
        return;
      }
      if (event.key.length === 1 && /\S/u.test(event.key)) {
        typeaheadRef.current += event.key.toLowerCase();
        clearTimeout(typeaheadTimerRef.current);
        typeaheadTimerRef.current = setTimeout(() => {
          typeaheadRef.current = "";
        }, TYPEAHEAD_MS);
        const prefix = typeaheadRef.current;
        const hit = enabled
          .map((index) => options[index])
          .find((option) => option?.label.toLowerCase().startsWith(prefix));
        if (hit) {
          const index = options.indexOf(hit);
          if (index >= 0) {
            setNavigation("keyboard");
            setActiveIndex(index);
          }
        }
      }
    };

    for (const doc of docs) {
      doc.addEventListener("keydown", onKeyDown, true);
    }
    return () => {
      for (const doc of docs) {
        doc.removeEventListener("keydown", onKeyDown, true);
      }
    };
  }, [activeIndex, close, commit, enabled, isOpen, move, options]);

  React.useEffect(() => () => clearTypeahead(), [clearTypeahead]);

  React.useEffect(() => {
    if (!isOpen || activeIndex < 0) return;
    const optionId = optionIds[activeIndex];
    if (!optionId) return;
    const popupDoc = getOwnerDocument(popupRef.current) ?? getOwnerDocument(triggerRef.current);
    const element = popupDoc?.getElementById(optionId);
    element?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, isOpen, optionIds]);

  const activeOptionId = isOpen && activeIndex >= 0 ? optionIds[activeIndex] : undefined;

  const onTriggerKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (isOpen) return;
      if (!["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) return;
      event.preventDefault();
      setNavigation("keyboard");
      open(event.key !== "ArrowDown");
      if (event.key === "ArrowDown") move(1);
    },
    [isOpen, move, open],
  );

  const onTriggerClick = React.useCallback(() => {
    if (disabled) return;
    if (isOpen) close();
    else {
      setNavigation("pointer");
      open(true);
    }
  }, [close, disabled, isOpen, open]);

  const getOptionProps = React.useCallback(
    (index: number) => {
      const option = options[index];
      return {
        id: optionIds[index] ?? `${listboxId}-option-${index}`,
        role: "option" as const,
        className: "fc-select__option",
        "data-active": (activeIndex === index ? "true" : "false") as "true" | "false",
        "aria-selected": option?.value === value,
        "aria-disabled": option?.disabled ? true : undefined,
        onPointerEnter: () => {
          setNavigation("pointer");
          setActiveIndex(index);
        },
        onClick: () => {
          if (option && !option.disabled) commit(option.value);
        },
      };
    },
    [activeIndex, commit, listboxId, optionIds, options, value],
  );

  return {
    isOpen,
    activeOptionId,
    placement,
    rootRef,
    triggerRef,
    popupRef,
    listboxId,
    rootProps: {
      ref: rootRef,
      className: "fc-select",
    },
    triggerProps: {
      ref: triggerRef,
      type: "button",
      role: "combobox",
      className: "fc-select__trigger",
      disabled,
      "aria-haspopup": "listbox",
      "aria-expanded": isOpen,
      "aria-controls": listboxId,
      "aria-activedescendant": activeOptionId,
      onClick: onTriggerClick,
      onKeyDown: onTriggerKeyDown,
    },
    listboxProps: {
      ref: popupRef,
      id: listboxId,
      role: "listbox",
      className: compact ? "fc-select__popup fc-select__popup--compact" : "fc-select__popup",
      "data-open": isOpen ? "true" : "false",
      "data-placement": placement,
      "data-nav": navigation,
      style: popupStyle,
    },
    getOptionProps,
  };
}


/**
 * Quiet Controls C′의 미끄러지는 워시(+다텀).
 *
 * 세그먼트 컨테이너(position: relative)의 첫 자식으로 넣으면, 활성 옵션
 * (`aria-pressed="true"` 또는 `.is-active`)의 offset 좌표 위에 `.segmented-thumb`
 * 장식을 얹고 선택 이동을 미끄러짐으로 잇는다. 시각과 전환은 전부 CSS 토큰
 * (--control-wash·brass 다텀)과 CSS transition이 지므로 prefers-reduced-motion
 * 단락도 CSS에서 함께 닫힌다. 자리를 잡기 전(is-placed 없음)에는 활성 옵션의
 * 자체 face가 그대로 서므로 JS가 늦는 프레임에도 선택 상태는 항상 보인다.
 */
export function SegmentedThumb({
  activeSelector = '[aria-pressed="true"], .is-active',
}: {
  readonly activeSelector?: string;
} = {}): React.ReactElement {
  const thumbRef = React.useRef<HTMLSpanElement | null>(null);

  React.useLayoutEffect(() => {
    const thumb = thumbRef.current;
    const host = thumb?.parentElement;
    if (!thumb || !host) return;

    const place = () => {
      const active = host.querySelector<HTMLElement>(activeSelector);
      // display:none 조상 아래에서는 offsetWidth가 0이다 — 그 좌표로 자리를 잡으면
      // 탭 복귀 프레임에 0폭 썸이 미끄러진다. 자리를 걷고 face 폴백에 맡긴다.
      // classList.add/remove는 값이 그대로여도 class 어트리뷰트를 다시 써서 MutationObserver
      // 레코드를 만든다 — 무조건 쓰면 아래 관찰과 무한 반향이 된다. 변할 때만 쓴다.
      if (!active || active.offsetWidth === 0) {
        if (thumb.classList.contains("is-placed")) thumb.classList.remove("is-placed");
        return;
      }
      // 첫 자리 잡기(또는 숨김 복귀)는 이동이 아니라 등장이다 — 좌상단 원점에서
      // 미끄러져 들어오는 유령 슬라이드가 보이지 않도록 전환 없이 앉힌다.
      const firstPlacement = !thumb.classList.contains("is-placed");
      if (firstPlacement) thumb.style.transition = "none";
      thumb.style.width = `${active.offsetWidth}px`;
      thumb.style.height = `${active.offsetHeight}px`;
      thumb.style.transform = `translate(${active.offsetLeft}px, ${active.offsetTop}px)`;
      if (firstPlacement) {
        thumb.classList.add("is-placed");
        void thumb.offsetWidth;
        thumb.style.transition = "";
      }
    };

    place();
    // 크기 변화(RO)와 활성 표식 변화(MO)를 함께 듣는다 — aria-pressed 토글은
    // 컨테이너의 어떤 크기도 바꾸지 않으므로 ResizeObserver만으로는 놓친다.
    // jsdom에는 ResizeObserver가 없다 — 관찰만 건너뛰고 place()는 항상 달린다
    // (조기 반환으로 훅 전체를 잠그면 테스트 환경이 배치 로직까지 잃는다).
    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    if (resizeObserver) {
      resizeObserver.observe(host);
      for (const child of host.children) {
        if (child !== thumb) resizeObserver.observe(child);
      }
    }
    const mutationObserver = new MutationObserver((records) => {
      // thumb 자신의 표식 변화는 place()의 메아리다 — 되울리면 무한 루프로 렌더러가 잠긴다.
      if (records.every((record) => record.target === thumb)) return;
      place();
    });
    mutationObserver.observe(host, {
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-pressed", "class"],
    });
    return () => {
      resizeObserver?.disconnect();
      mutationObserver.disconnect();
    };
  }, [activeSelector]);

  return <span ref={thumbRef} className="segmented-thumb" aria-hidden="true" />;
}


/**
 * 떠 있는 크롬(화면 머리·입력 독 등)의 높이를 `target`의 CSS 사용자 속성으로 옮겨 적는다. 크롬 밑으로 흐르는 스크롤
 * 내용은 이 값만큼 크롬 뒤로 늘어나고 같은 값만큼 안쪽 여백을 두어, 스크롤 끝의 첫·마지막 줄이 크롬에 가리지 않는다. 큰 글자 배율이나
 * 여러 줄 입력으로 크롬이 자라면 따라 적는다. `measure`가 없으면 `source`의 테두리 상자 높이다. 상자가 없는 원천(`display: contents`·
 * `display: none`)은 0이다. 원천이나 대상이 나중에 마운트·교체되면(조건부 머리) 다음 커밋에서 다시 붙고, 사라지면 속성을 지운다.
 *
 * 첫 연결은 레이아웃 단계에서 잰다. 위치까지 읽는 맞춤 측정은 입력·창 크기·크롬의 DOM 변경도 그리기 전에 반영한다.
 * 그 밖의 크기 변화는 관찰자 알림을 받은 다음 프레임에 적는다 — 알림 안에서 적으면 바뀐 여백이 같은
 * 프레임에 원천과 같은 깊이의 관찰 대상(예: 목차가 보는 문서 스크롤 영역)의 크기를 바꿔, 브라우저가 그 알림을 넘기지 못하고
 * `ResizeObserver loop completed with undelivered notifications` 오류를 낸다. 값이 그대로면 적지 않는다.
 */
export function useChromeHeightProperty(
  source: React.RefObject<HTMLElement | null>,
  target: React.RefObject<HTMLElement | null>,
  property: `--${string}`,
  measure?: (source: HTMLElement) => number,
): void {
  const measureRef = React.useRef(measure);
  measureRef.current = measure;
  const bound = React.useRef<{ readonly node: HTMLElement; readonly host: HTMLElement; readonly property: `--${string}`; readonly custom: boolean; readonly onCommit: () => void; readonly release: () => void } | null>(null);
  const release = React.useCallback(() => {
    bound.current?.release();
    bound.current = null;
  }, []);
  // 매 커밋 뒤 원천·대상의 정체를 견준다 — 관찰자가 붙은 기본 측정은 크기 변동 시 ResizeObserver가
  // 갱신하므로 매 리렌더마다 동기 getBoundingClientRect() 강제 레이아웃을 일으키지 않는다.
  React.useLayoutEffect(() => {
    const node = source.current;
    const host = target.current;
    const current = bound.current;
    const custom = !!measureRef.current;
    if (current && current.node === node && current.host === host && current.property === property && current.custom === custom) {
      current.onCommit();
      return;
    }
    release();
    if (!node || !host) return;
    let written: string | null = null;
    let frame: number | null = null;
    const apply = (height: number) => {
      const value = `${Math.max(0, Math.ceil(height))}px`;
      if (value === written) return;
      written = value;
      host.style.setProperty(property, value);
    };
    const write = () => {
      frame = null;
      const height = measureRef.current ? measureRef.current(node) : node.getBoundingClientRect().height;
      apply(height);
    };
    write();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver((entries) => {
      if (!measureRef.current) {
        const block = entries[entries.length - 1]?.borderBoxSize?.[0]?.blockSize;
        if (typeof block === "number") {
          if (frame !== null) cancelAnimationFrame(frame);
          frame = requestAnimationFrame(() => { frame = null; apply(block); });
          return;
        }
      }
      if (frame === null) frame = requestAnimationFrame(write);
    });
    const sync = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      write();
      // 대상에 방금 쓴 사용자 속성이 다시 측정을 부르지 않게 한다.
      mutations?.takeRecords();
    };
    const mutations = custom && observer && typeof MutationObserver !== "undefined" ? new MutationObserver(sync) : null;
    const view = getOwnerWindow(node);
    if (custom) {
      observer?.observe(node, { box: "border-box" });
      observer?.observe(host, { box: "border-box" });
      // 독 안의 여러 줄 입력·조건부 크롬과, 독을 감싼 면의 숨김·배치 전환을 듣는다.
      // 형제인 대화 로그의 본문 변경까지 구독하지 않는다.
      mutations?.observe(node, { subtree: true, childList: true, characterData: true, attributes: true });
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        mutations?.observe(parent, { attributes: true, childList: true });
        if (parent === host) break;
      }
      node.addEventListener("input", sync);
      view?.addEventListener("resize", sync);
    } else {
      observer?.observe(node);
    }
    bound.current = {
      node,
      host,
      property,
      custom,
      onCommit: () => {
        // 같은 커밋의 변경은 레이아웃 단계에서 먼저 소진한다. 자식만 바뀌면 관찰자가 대신 처리한다.
        if (!observer || (custom && (!mutations || mutations.takeRecords().length))) sync();
      },
      release: () => {
        mutations?.disconnect();
        if (custom) {
          node.removeEventListener("input", sync);
          view?.removeEventListener("resize", sync);
        }
        observer?.disconnect();
        if (frame !== null) cancelAnimationFrame(frame);
        host.style.removeProperty(property);
      },
    };
  });
  React.useLayoutEffect(() => release, [release]);
}


/** 떠 있는 판과 창 가장자리 사이에 남기는 최소 여백(px). */
const VIEWPORT_FIT_MARGIN = 8;

/**
 * 닻에 붙어 열린 팝오버(CSS `position: absolute`·`fixed` 어느 쪽이든)가 창 밖으로 나가면 안쪽으로 밀어 넣는다. 판의 제자리 계산은
 * 그대로 두고, 측정한 넘침만큼 CSS `translate`를 얹는다 — `transform`을 쓰는 열림 동작과 겹치지 않고, 닫혀서 다시 열리면 새로 잰다.
 * 판이 창보다 크면 왼쪽·위쪽 끝을 지킨다(글머리가 잘리지 않게). 열려 있는 동안 창 크기가 바뀌면 다시 잰다.
 */
export function useViewportFit(target: React.RefObject<HTMLElement | null>, open: boolean): void {
  usePopupViewportFit(target, open, VIEWPORT_FIT_MARGIN);
}


/** 공용 선 체크 — 기본 1em, 메뉴는 14px. 자리의 CSS가 크기를 덮고 색은 행 잉크를 따른다. */
export function MenuCheckGlyph({ size = "1em", strokeWidth = 1.5, ...props }: Omit<React.SVGProps<SVGSVGElement>, "children" | "viewBox"> & { size?: number | string }): React.ReactElement {
  return <svg width={size} height={size} fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...props} viewBox="0 0 16 16"><path d="M2.5 8.35 7.15 12 13.5 4.9" /></svg>;
}

/** 추가 행의 선 십자 — 글꼴의 + 기준선 대신 아이콘 상자 가운데에 선다. */
export function PlusGlyph(): React.ReactElement {
  return <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true" focusable="false"><path d="M8 2.5v11M2.5 8h11" /></svg>;
}

export type ChevronDirection = "down" | "up" | "left" | "right";

/* 좌측 사이드바 아코디언의 선 꺾쇠 하나를 네 방향으로 둔다. 회전 변환 없이 방향마다 path를 따로 두어, 쓰는 곳의 transform(접힘 회전 등)과 겹치지 않는다. */
const CHEVRON_PATHS: Record<ChevronDirection, string> = {
  down: "M3.8 6 8 10.2 12.2 6",
  up: "M3.8 10 8 5.8 12.2 10",
  right: "M6 3.8 10.2 8 6 12.2",
  left: "M10 3.8 5.8 8 10 12.2",
};

/**
 * 화살표 표식 — 글자 「›」「‹」 대신 그리는 선 꺾쇠. 폰트 설정과 무관하게 사이드바 아코디언과 같은 모양·굵기로 선다.
 * 기본 크기는 1em이라 자리의 글자 크기를 따르고, 자리의 CSS가 width/height로 덮어쓸 수 있다. 색은 currentColor다.
 */
export function ChevronGlyph({ direction, className }: { direction: ChevronDirection; className?: string }): React.ReactElement {
  return (
    <svg className={className} viewBox="0 0 16 16" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth={1.45} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={CHEVRON_PATHS[direction]} />
    </svg>
  );
}

interface PointerDragCallbacks {
  onStart(): void;
  onMove(event: PointerEvent): void;
  /** null은 취소다. 놓기 동작이나 영속 저장을 실행하지 않는다. */
  onEnd(event: PointerEvent | null): void;
}

/**
 * 목록·그래프·폭 손잡이·떠 있는 창의 포인터 수명. 다시 잡기 전에 이전 추적과 리스너를 모두 끝낸다.
 * 결과물 창·지휘관 창이 함께 쓰므로 파운데이션에 둔다.
 */
export function usePointerDrag() {
  const active = React.useRef<(() => void) | null>(null);
  React.useEffect(() => () => active.current?.(), []);

  return (event: React.PointerEvent, owner: HTMLElement, callbacks: PointerDragCallbacks) => {
    if (event.button !== 0 || !event.isPrimary) return;
    active.current?.();
    const pointerId = event.pointerId;
    const doc = owner.ownerDocument, win = doc.defaultView!;
    let ended = false;
    const finish = (end: PointerEvent | null) => {
      if (ended) return;
      ended = true;
      active.current = null;
      win.removeEventListener("pointermove", move, true);
      win.removeEventListener("pointerup", up, true);
      win.removeEventListener("pointercancel", cancelPointer, true);
      win.removeEventListener("blur", cancel);
      win.removeEventListener("keydown", key, true);
      doc.removeEventListener("visibilitychange", visibility);
      owner.removeEventListener("lostpointercapture", lostCapture);
      if (owner.hasPointerCapture(pointerId)) owner.releasePointerCapture(pointerId);
      callbacks.onEnd(end);
    };
    const cancel = () => finish(null);
    const cancelPointer = (next: PointerEvent) => { if (next.pointerId === pointerId) cancel(); };
    const lostCapture = (next: PointerEvent) => {
      // 빠르게 다시 잡은 뒤 도착한 이전 lost 이벤트로 새 캡처까지 취소하지 않는다.
      if (next.pointerId === pointerId && !owner.hasPointerCapture(pointerId)) cancel();
    };
    const move = (next: PointerEvent) => {
      if (ended || next.pointerId !== pointerId) return;
      // 영역 밖에서 놓았거나 캡처가 끊긴 경우도, 눌리지 않은 이동으로 다시 끌리지 않는다.
      if ((next.buttons & 1) === 0) { cancel(); return; }
      callbacks.onMove(next);
    };
    const up = (next: PointerEvent) => { if (next.pointerId === pointerId) finish(next); };
    const key = (next: KeyboardEvent) => {
      if (next.key !== "Escape") return;
      next.preventDefault(); next.stopPropagation(); cancel();
    };
    const visibility = () => { if (doc.hidden) cancel(); };
    active.current = cancel;
    win.addEventListener("pointermove", move, true);
    win.addEventListener("pointerup", up, true);
    win.addEventListener("pointercancel", cancelPointer, true);
    win.addEventListener("blur", cancel);
    win.addEventListener("keydown", key, true);
    doc.addEventListener("visibilitychange", visibility);
    owner.addEventListener("lostpointercapture", lostCapture);
    try { owner.setPointerCapture(pointerId); }
    catch { cancel(); return; }
    callbacks.onStart();
  };
}


export interface ConfirmDialogProps {
  readonly question: React.ReactNode;
  readonly cancelLabel: string;
  readonly confirmLabel: string;
  /** 파괴적이면 coral 채움, 아니면 primary 채움이다. */
  readonly danger?: boolean;
  readonly busy?: boolean;
  readonly error?: string | null;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}


/**
 * 공용 확인 팝업 — 제목·닫기·구분선 없이 질문 한 문장과 같은 너비의 알약 단추 두 개만 둔다.
 * Esc·바깥 클릭은 취소, 첫 포커스는 취소 단추, Tab은 카드 안에 갇힌다. 라벨은 호출하는 쪽이 넘긴다.
 * 키 처리는 document에서 가로채서, 진행 중에 단추가 비활성화돼 포커스가 빠져도 Esc·Tab이
 * 계속 동작한다(진행 중에는 닫히지 않는다).
 */
export function ConfirmDialog({ question, cancelLabel, confirmLabel, danger = false, busy = false, error, onCancel, onConfirm }: ConfirmDialogProps): React.ReactElement {
  const questionId = React.useId();
  const layerId = usePopupLayerId();
  const cardRef = React.useRef<HTMLDivElement>(null);
  const cancelRef = React.useRef<HTMLButtonElement>(null);

  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: cardRef,
    outsidePolicy: "topmost",
    // busy 중에도 Escape는 최상단에서 preventDefault + stopPropagation으로 삼켜 아래 층으로 새지 않게 막고, 닫기만 보류한다.
    onDismiss: () => { if (!busy) onCancel(); },
  });

  usePopupFocus({
    open: true,
    layerId,
    containerRef: cardRef,
    initialFocusRef: cancelRef,
    trapTab: true,
    restoreFocus: true,
  });

  // 진행 중에는 카드 안 단추가 전부 비활성화다 — 포커스가 어디에 있든 카드로 둔다.
  // 비활성화 직후에는 브라우저가 아직 blur 전이라 카드 안에 있어도 카드로 옮긴다.
  React.useEffect(() => {
    const root = cardRef.current;
    if (!root) return;
    const doc = getOwnerDocument(root);
    if (busy) {
      if (doc?.activeElement !== root) root.focus();
    } else if (doc && !root.contains(doc.activeElement)) {
      cancelRef.current?.focus();
    }
  }, [busy]);

  return (
    <PopupPortal open layerId={layerId} mode="modal" blocking>
      <div className="fc-confirm-scrim" role="presentation">
        <div ref={cardRef} className="fc-confirm" role={danger ? "alertdialog" : "dialog"} aria-modal="true" aria-labelledby={questionId} tabIndex={-1}>
          <p id={questionId} className="fc-confirm__question">{question}</p>
          {error ? <p className="fc-confirm__error" role="alert">{error}</p> : null}
          <div className="fc-confirm__actions">
            <button ref={cancelRef} type="button" className="fc-confirm__button fc-confirm__button--cancel" disabled={busy} onClick={onCancel}>{cancelLabel}</button>
            <button type="button" className={`fc-confirm__button ${danger ? "fc-confirm__button--danger" : "fc-confirm__button--action"}`} disabled={busy} onClick={onConfirm}>{confirmLabel}</button>
          </div>
        </div>
      </div>
    </PopupPortal>
  );
}
