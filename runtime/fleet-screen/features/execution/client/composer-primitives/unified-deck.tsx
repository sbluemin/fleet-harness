import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Translate } from "@fleet-console/i18n";
import { highlightIndices } from "../../../../core/client/src/integration/highlight-indices.js";
import type { ComposerMessageKey } from "./messages.js";
import type { ComposerRefTone } from "./rich-editor-model.js";
import { DeckCheckIcon, DeckChevronLeft, DeckChevronRight } from "./inline-ref-icons.js";

/**
 * 사령관·지휘관·태스크포스 공용 통합 `@` · `/` 팝업 덱(v2 시안 사양).
 *
 * - 입력창 캡슐과 100% 동일 폭(480px 캡 없음), 캡슐 위 간격 5px, 최대 높이 min(384px, 46vh),
 *   반경 20px, 패딩 6px, 행 높이 34px, 행 반경 10px, 아이콘 16px.
 * - 비어 있는 섹션은 렌더링하지 않으며, 섹션 헤더는 스크롤 시 상단에 고정(sticky)된다.
 * - `/` 설정 항목 중 `children` 을 가진 항목은 오른쪽 꺾쇠(`>`)를 달고 하위 메뉴로 드릴다운한다.
 * - 키보드 ↑↓ 자동 스크롤은 `offsetTop`·`scrollIntoView` 를 절대 쓰지 않고
 *   `getBoundingClientRect()` 로 submenuBar + 해당 섹션 sticky header 높이를 계산해
 *   `deckEl.scrollTop` 만 직접 보정한다(배경 채팅 스크롤·입력 포커스 이탈 방지).
 */

export interface UnifiedDeckItem {
  readonly labelPrefix?: React.ReactNode;
  readonly id: string;
  readonly label: string;
  readonly title?: string;
  readonly matchedIndices?: readonly number[];
  /** 검색 필터링에 추가로 매칭할 키워드(플러그인 id·작전 구역 등). */
  readonly searchText?: string;
  readonly desc?: string;
  /** 오른쪽 끝 현재 값 텍스트(예: "Opus", "High", "다크"). */
  readonly value?: string;
  /** 오른쪽 끝 커스텀 메타(진행 링, "수신자 교체", "첨부됨" 등). */
  readonly meta?: ReactNode;
  readonly icon?: ReactNode;
  readonly tone?: ComposerRefTone;
  readonly checked?: boolean;
  readonly disabled?: boolean;
  readonly ariaLabel?: string;
  /** 설정 하위 드릴다운 항목. 있으면 행 끝에 `>` 꺾쇠가 서고 Enter/→/클릭으로 진입한다. */
  readonly children?: readonly UnifiedDeckItem[];
  readonly onSelect?: () => void;
}

export interface UnifiedDeckSection {
  readonly id: string;
  readonly title: string;
  readonly hint?: string;
  /** 계층 검색이 소속을 보여 주려고 남긴 부모까지 다시 거르지 않는다. */
  readonly prefiltered?: boolean;
  readonly items: readonly UnifiedDeckItem[];
}

export interface UnifiedDeckKeyEvent {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly keyCode?: number;
  readonly nativeEvent: { readonly isComposing?: boolean };
  preventDefault(): void;
  stopPropagation(): void;
}

export interface UnifiedDeckController {
  readonly submenuParent: UnifiedDeckItem | null;
  readonly sections: readonly UnifiedDeckSection[];
  readonly flatRows: readonly UnifiedDeckItem[];
  readonly activeIndex: number;
  readonly navTick: number;
  readonly triggerKey: string;
  readonly setActiveFromPointer: (index: number) => void;
  readonly activateItem: (item: UnifiedDeckItem | undefined) => void;
  readonly exitSubmenu: () => void;
  readonly onKeyDown: (event: UnifiedDeckKeyEvent, dismiss: () => void) => boolean;
}

function matchesDeckQuery(item: UnifiedDeckItem, needle: string): boolean {
  if (!needle) return true;
  const hay = `${item.label} ${item.searchText ?? ""} ${item.desc ?? ""}`.toLowerCase();
  return hay.includes(needle);
}

function firstSelectableIndex(rows: readonly UnifiedDeckItem[], preferred: number): number {
  if (preferred >= 0 && preferred < rows.length && !rows[preferred]!.disabled) return preferred;
  return rows.findIndex((row) => !row.disabled);
}

/**
 * 통합 덱의 필터링·서브메뉴 드릴다운·키보드 탐색 상태를 관리하는 공용 훅.
 * `triggerKey` 가 바뀌면(예: `@`↔`/` 전환, 새 트리거 위치) 서브메뉴와 활성 행을 초기화한다.
 */
export function useUnifiedDeckController(options: {
  readonly open: boolean;
  readonly mode: "at" | "slash" | null;
  readonly query: string;
  readonly triggerKey: string;
  readonly sections: readonly UnifiedDeckSection[];
  readonly chooseSectionTitle: string;
}): UnifiedDeckController {
  const { open, mode, query, triggerKey, sections: rawSections, chooseSectionTitle } = options;
  const [submenuParentId, setSubmenuParentId] = useState<string | null>(null);
  const [submenuQuery, setSubmenuQuery] = useState("");
  const [activeIndexState, setActiveIndexState] = useState(0);
  const [navTick, setNavTick] = useState(0);

  // 트리거 모드/위치가 바뀌면 서브메뉴와 활성 인덱스를 초기화한다.
  useEffect(() => {
    setSubmenuParentId(null);
    setSubmenuQuery("");
    setActiveIndexState(0);
  }, [triggerKey, mode]);

  // 질의가 바뀌면 활성 행을 맨 위로 돌린다.
  useEffect(() => {
    setActiveIndexState(0);
  }, [query, submenuParentId]);

  useEffect(() => {
    if (!open) {
      setSubmenuParentId(null);
      setSubmenuQuery("");
      setActiveIndexState(0);
    }
  }, [open]);

  const submenuParent = useMemo(() => {
    if (!open || mode !== "slash" || !submenuParentId) return null;
    for (const section of rawSections) {
      const hit = section.items.find((item) => item.id === submenuParentId);
      if (hit && hit.children && hit.children.length > 0) return hit;
    }
    return null;
  }, [open, mode, submenuParentId, rawSections]);

  const sections = useMemo((): readonly UnifiedDeckSection[] => {
    if (!open) return [];
    if (submenuParent && submenuParent.children) {
      const needle = submenuQuery.trim().toLowerCase();
      const filtered = submenuParent.children.filter((item) => matchesDeckQuery(item, needle));
      return filtered.length > 0 ? [{ id: `sub:${submenuParent.id}`, title: chooseSectionTitle, items: filtered }] : [];
    }
    const needle = query.trim().toLowerCase();
    const out: UnifiedDeckSection[] = [];
    for (const section of rawSections) {
      const items = section.prefiltered ? section.items : section.items.filter((item) => matchesDeckQuery(item, needle));
      if (items.length > 0) out.push({ ...section, items });
    }
    return out;
  }, [open, submenuParent, submenuQuery, query, rawSections, chooseSectionTitle]);

  const flatRows = useMemo(
    () => sections.flatMap((section) => section.items),
    [sections],
  );

  const activeIndex = firstSelectableIndex(flatRows, activeIndexState);

  const exitSubmenu = useCallback(() => {
    setSubmenuParentId(null);
    setSubmenuQuery("");
    setActiveIndexState(0);
    setNavTick((n) => n + 1);
  }, []);

  const activateItem = useCallback((item: UnifiedDeckItem | undefined) => {
    if (!item || item.disabled) return;
    if (mode === "slash" && item.children && item.children.length > 0) {
      setSubmenuParentId(item.id);
      setSubmenuQuery("");
      setActiveIndexState(0);
      setNavTick((n) => n + 1);
      return;
    }
    item.onSelect?.();
  }, [mode]);

  const setActiveFromPointer = useCallback((index: number) => {
    setActiveIndexState((current) => (current === index ? current : index));
  }, []);

  const onKeyDown = useCallback((event: UnifiedDeckKeyEvent, dismiss: () => void): boolean => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (flatRows.length === 0 || activeIndex < 0) return false;
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      for (let offset = 1; offset <= flatRows.length; offset += 1) {
        const next = (activeIndex + step * offset + flatRows.length * offset) % flatRows.length;
        if (!flatRows[next]!.disabled) {
          setActiveIndexState(next);
          setNavTick((n) => n + 1);
          break;
        }
      }
      return true;
    }
    if (event.key === "ArrowRight" && mode === "slash" && !submenuParent) {
      const current = activeIndex >= 0 ? flatRows[activeIndex] : undefined;
      if (current && current.children && current.children.length > 0 && !current.disabled) {
        event.preventDefault();
        activateItem(current);
        return true;
      }
      return false;
    }
    if (event.key === "ArrowLeft" && mode === "slash" && submenuParent) {
      event.preventDefault();
      exitSubmenu();
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (submenuParent) {
        exitSubmenu();
      } else {
        dismiss();
      }
      return true;
    }
    if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
      if (flatRows.length > 0 && activeIndex >= 0) {
        event.preventDefault();
        activateItem(flatRows[activeIndex]);
        return true;
      }
      // 선택할 수 없는 소속 행만 남아도 Enter가 @검색어를 그대로 전송하면 안 된다.
      if (event.key === "Tab" || (mode === "at" && flatRows.length > 0)) {
        event.preventDefault();
        return true;
      }
    }
    return false;
  }, [flatRows, activeIndex, mode, submenuParent, activateItem, exitSubmenu]);

  return {
    submenuParent,
    sections,
    flatRows,
    activeIndex,
    navTick,
    triggerKey,
    setActiveFromPointer,
    activateItem,
    exitSubmenu,
    onKeyDown,
  };
}

/**
 * 핵심 스크롤 보정(v2 시안 알고리즘):
 * `row.offsetTop` 이나 `element.scrollIntoView()` 를 절대 쓰지 않고
 * `getBoundingClientRect()` 로 submenuBar + 해당 섹션 sticky header 높이를 계산해
 * `deckEl.scrollTop` 만 직접 보정한다.
 */
export function scrollUnifiedDeckRowIntoView(
  deckEl: HTMLElement,
  rowEl: HTMLElement,
  activeIndex: number,
): void {
  if (activeIndex === 0) {
    deckEl.scrollTop = 0;
    return;
  }
  const deckRect = deckEl.getBoundingClientRect();
  const rowRect = rowEl.getBoundingClientRect();
  const submenuBar = deckEl.querySelector<HTMLElement>(".fc-unified-deck-submenu-bar");
  const submenuH = submenuBar ? submenuBar.getBoundingClientRect().height : 0;
  const section = rowEl.closest<HTMLElement>(".fc-unified-deck-section");
  const header = section?.querySelector<HTMLElement>(".fc-unified-deck-section-header") ?? null;
  const headerH = header ? header.getBoundingClientRect().height : 0;
  const topSafe = submenuH + headerH + 4;
  const bottomSafe = 6;

  const visibleTop = deckRect.top + topSafe;
  const visibleBottom = deckRect.bottom - bottomSafe;

  if (rowRect.bottom > visibleBottom) {
    deckEl.scrollTop += rowRect.bottom - visibleBottom;
  } else if (rowRect.top < visibleTop) {
    deckEl.scrollTop -= visibleTop - rowRect.top;
  }
}

function renderHighlightedText(text: string, query: string): ReactNode {
  const trimmed = query.trim();
  if (!trimmed) return text;
  const idx = text.toLowerCase().indexOf(trimmed.toLowerCase());
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark>{text.slice(idx, idx + trimmed.length)}</mark>
      {text.slice(idx + trimmed.length)}
    </>
  );
}

/** 입력창 위와 아래에 남은 높이. */
function readDeckRoom(deckEl: HTMLElement): { readonly above: number; readonly below: number } | null {
  const anchor = deckEl.offsetParent;
  if (!anchor || anchor.nodeType !== Node.ELEMENT_NODE) return null;
  const anchorEl = anchor as HTMLElement;
  const win = deckEl.ownerDocument.defaultView ?? window;
  let top = 0;
  let bottom = win.innerHeight;
  for (let node = anchorEl.parentElement; node; node = node.parentElement) {
    const style = win.getComputedStyle(node);
    // 자리를 내어 준 상자는 아무것도 자르지 않는다. 크기도 0으로 재인다.
    if (style.overflowY === "visible" || style.display === "contents") continue;
    const rect = node.getBoundingClientRect();
    top = Math.max(top, rect.top);
    bottom = Math.min(bottom, rect.bottom);
  }
  const box = anchorEl.getBoundingClientRect();
  // 사각형은 화면 px이고 목록의 높이는 CSS px다.
  const scale = anchorEl.offsetHeight > 0 && box.height > 0 ? box.height / anchorEl.offsetHeight : 1;
  return { above: (box.top - top) / scale - 8, below: (bottom - box.bottom) / scale - 8 };
}

export interface UnifiedComposerDeckProps {
  readonly id: string;
  readonly t: Translate<ComposerMessageKey>;
  readonly query: string;
  readonly controller: UnifiedDeckController;
  readonly note?: ReactNode;
  readonly emptyText?: string;
  readonly className?: string;
}

export function UnifiedComposerDeck({
  id,
  t,
  query,
  controller,
  note,
  emptyText,
  className,
}: UnifiedComposerDeckProps) {
  const deckRef = useRef<HTMLDivElement | null>(null);
  const scrolled = useRef(false);
  const below = useRef(false);

  useLayoutEffect(() => {
    const deck = deckRef.current;
    if (!deck) return;
    // 입력 처리 중 레이아웃을 강제하지 않고, 브라우저가 배치한 뒤 첫 페인트 전에 한 번만 잰다.
    const place = () => {
      const found = readDeckRoom(deck);
      if (!found) return;
      // 한 번 뒤집은 목록은 검색으로 짧아져도 아래에 둔다.
      below.current ||= found.above < deck.offsetHeight && found.below > found.above;
      const room = Math.floor(below.current ? found.below : found.above);
      deck.classList.toggle("is-below", below.current);
      deck.style.maxHeight = room > 0 && room < 384 ? `min(46vh, ${room}px)` : "";
    };
    if (typeof ResizeObserver === "undefined") return place();
    const observer = new ResizeObserver(() => {
      observer.disconnect();
      place();
    });
    observer.observe(deck);
    return () => observer.disconnect();
  }, [controller.sections.length, controller.submenuParent?.id]);

  // 질의가 바뀔 때 별도 렌더 없이 스크롤을 되돌린다. 이미 맨 위라면 배치를 읽을 필요가 없다.
  useLayoutEffect(() => {
    const deck = deckRef.current;
    if (!deck || controller.activeIndex < 0 || (controller.activeIndex === 0 && !scrolled.current)) return;
    const row = deck.querySelector<HTMLElement>(`.fc-unified-deck-row[data-deck-idx="${controller.activeIndex}"]`);
    if (row) {
      scrollUnifiedDeckRowIntoView(deck, row, controller.activeIndex);
      scrolled.current = deck.scrollTop > 0;
    }
  }, [controller.activeIndex, controller.navTick, controller.submenuParent?.id, controller.triggerKey, query]);

  let flatCursor = 0;
  const hasSubmenu = controller.submenuParent !== null;
  const hasRows = controller.flatRows.length > 0;
  const highlightQuery = hasSubmenu ? "" : query;

  return (
    <div
      ref={deckRef}
      data-keep-objective-active=""
      id={id}
      className={[
        "fc-unified-deck",
        hasSubmenu ? "has-submenu" : null,
        className,
      ].filter(Boolean).join(" ")}
      onScroll={(event) => { scrolled.current = event.currentTarget.scrollTop > 0; }}
      {...(hasRows ? { role: "listbox", "aria-label": t("composer.deck.aria") } : {})}
      onMouseDown={(event) => event.preventDefault()}
    >
      {controller.submenuParent ? (
        <div className="fc-unified-deck-submenu-bar">
          <button
            type="button"
            className="fc-unified-deck-back"
            onMouseDown={(event) => event.preventDefault()}
            onClick={controller.exitSubmenu}
          >
            <span className="fc-unified-deck-chevron" aria-hidden="true"><DeckChevronLeft /></span>
            <span className="fc-unified-deck-back-label">
              {controller.submenuParent.label}
              {controller.submenuParent.desc ? ` · ${controller.submenuParent.desc}` : ""}
            </span>
          </button>
          <span className="fc-unified-deck-back-hint">{t("composer.deck.backHint")}</span>
        </div>
      ) : null}

      {note ? <p className="fc-unified-deck-note" role="status">{note}</p> : null}

      {hasRows ? controller.sections.map((section) => (
        <div key={section.id} className="fc-unified-deck-section" role="group" aria-label={section.title} aria-description={section.hint} data-section-id={section.id}>
          <div className="fc-unified-deck-section-header" aria-hidden="true">
            {section.title}
            {section.hint ? <span className="fc-unified-deck-section-hint">{section.hint}</span> : null}
          </div>
          {section.items.map((item) => {
            const idx = flatCursor++;
            const isActive = idx === controller.activeIndex;
            const hasChildren = Array.isArray(item.children) && item.children.length > 0;
            return (
              <Fragment key={item.id}>
                <button
                  type="button"
                  id={`${id}-opt-${idx}`}
                  data-deck-idx={idx}
                  data-deck-item-id={item.id}
                  role="option"
                  tabIndex={-1}
                  aria-selected={isActive}
                  aria-disabled={item.disabled || undefined}
                  aria-label={item.ariaLabel}
                  title={item.title}
                  className={[
                    "fc-unified-deck-row",
                    isActive ? "is-active" : null,
                    item.disabled ? "is-dim" : null,
                  ].filter(Boolean).join(" ")}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseMove={() => {
                    if (!item.disabled && idx !== controller.activeIndex) {
                      controller.setActiveFromPointer(idx);
                    }
                  }}
                  onClick={() => {
                    if (!item.disabled) controller.activateItem(item);
                  }}
                >
                  <span
                    className={`fc-unified-deck-icon${item.tone ? ` is-ref-${item.tone}` : ""}`}
                    aria-hidden="true"
                  >
                    {item.icon ?? null}
                  </span>
                  <span className="fc-unified-deck-main">
                    <span className="fc-unified-deck-name">
                      {item.labelPrefix}{item.matchedIndices ? highlightIndices(item.label, item.matchedIndices) : renderHighlightedText(item.label, highlightQuery)}
                    </span>
                    {item.desc ? <span className="fc-unified-deck-desc">{item.desc}</span> : null}
                  </span>
                  <span className="fc-unified-deck-trail">
                    {item.meta ?? null}
                    {item.value ? <span className="fc-unified-deck-value">{item.value}</span> : null}
                    {item.checked ? (
                      <span className="fc-unified-deck-check" aria-hidden="true"><DeckCheckIcon /></span>
                    ) : null}
                    {hasChildren ? (
                      <span className="fc-unified-deck-chevron" aria-hidden="true"><DeckChevronRight /></span>
                    ) : null}
                  </span>
                </button>
              </Fragment>
            );
          })}
        </div>
      )) : (
        <div className="fc-unified-deck-empty" role="status">
          {emptyText ?? t("composer.deck.empty")}
        </div>
      )}
    </div>
  );
}
