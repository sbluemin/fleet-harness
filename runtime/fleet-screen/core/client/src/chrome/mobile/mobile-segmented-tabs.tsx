import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { isMobileReducedMotion } from "./mobile-motion.js";
import "./mobile-conversation.css";
import "./mobile-overlay-motion.css";

export interface MobileSegmentedTabItem {
  readonly id: string;
  readonly title: string;
  readonly alert?: boolean;
}

/**
 * 모바일 상세 공용 탭 막대·스크롤 틀 — 대화 정보 화면과 단독 목표 상세가 같은 세그먼트 막대, 움직이는 밑줄,
 * 스크롤 상태, `data-info-bar`를 공유한다.
 */
export function MobileSegmentedTabs({
  tabs,
  activeTabId,
  onSelectTab,
  tabsAriaLabel,
  chromeFlow,
  header,
  children,
}: {
  readonly tabs: readonly MobileSegmentedTabItem[];
  readonly activeTabId: string;
  readonly onSelectTab: (id: string) => void;
  readonly tabsAriaLabel: string;
  readonly chromeFlow?: boolean;
  readonly header?: ReactNode;
  readonly children: ReactNode;
}) {
  const tabIndex = Math.max(0, tabs.findIndex((item) => item.id === activeTabId));
  const prevTabRef = useRef({ id: activeTabId, index: tabIndex });
  const tabMotionRef = useRef("");
  if (prevTabRef.current.id !== activeTabId) {
    tabMotionRef.current = tabIndex >= prevTabRef.current.index ? " mobile-ov-tab-forward" : " mobile-ov-tab-backward";
    prevTabRef.current = { id: activeTabId, index: tabIndex };
  }
  const tabMotionClass = tabMotionRef.current;

  const screenRef = useRef<HTMLElement | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const handleScroll = useCallback(() => {
    const next = (screenRef.current?.scrollTop ?? 0) > 4;
    setScrolled((prev) => (prev === next ? prev : next));
  }, []);
  const mountedTabRef = useRef(activeTabId);
  useLayoutEffect(() => {
    if (mountedTabRef.current === activeTabId) return;
    mountedTabRef.current = activeTabId;
    const screen = screenRef.current;
    if (screen && screen.scrollTop > 0) screen.scrollTop = 0;
    setScrolled(false);
  }, [activeTabId]);

  const segmentsRef = useRef<HTMLDivElement | null>(null);
  const tabButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  const tabInnerRefs = useRef(new Map<string, HTMLSpanElement>());
  const indicatorRef = useRef<HTMLSpanElement | null>(null);
  const indicatorReadyRef = useRef(false);
  const activeTabRef = useRef({ id: activeTabId, index: tabIndex, count: tabs.length });
  activeTabRef.current = { id: activeTabId, index: tabIndex, count: tabs.length };
  const hasSegmented = tabs.length > 1;
  useLayoutEffect(() => {
    const frame = screenRef.current?.closest(".mobile-frame");
    if (!frame) return;
    if (hasSegmented) frame.setAttribute("data-info-bar", "segmented");
    else if (scrolled) frame.setAttribute("data-info-bar", "scrolled");
    else frame.removeAttribute("data-info-bar");
    return () => { frame.removeAttribute("data-info-bar"); };
  }, [hasSegmented, scrolled]);

  const tabIdsKey = tabs.map((item) => `${item.id}:${item.title}`).join("|");
  const syncIndicator = useCallback((animate: boolean) => {
    const navEl = segmentsRef.current;
    const indicatorEl = indicatorRef.current;
    if (!navEl || !indicatorEl) return;
    const { id: activeId, index: activeIndex, count: tabCount } = activeTabRef.current;
    const innerEl = tabInnerRefs.current.get(activeId) ?? tabButtonRefs.current.get(activeId);
    if (!innerEl) return;
    const navRect = navEl.getBoundingClientRect();
    const innerRect = innerEl.getBoundingClientRect();
    const instant = !animate || isMobileReducedMotion();
    indicatorEl.style.transition = instant ? "none" : "";
    if (navRect.width <= 0 || innerRect.width <= 0) {
      indicatorEl.style.width = `${100 / Math.max(1, tabCount)}%`;
      indicatorEl.style.transform = `translate3d(${activeIndex * 100}%, 0, 0)`;
    } else {
      const left = innerRect.left - navRect.left + navEl.scrollLeft;
      indicatorEl.style.width = `${Math.round(innerRect.width * 100) / 100}px`;
      indicatorEl.style.transform = `translate3d(${Math.round(left * 100) / 100}px, 0, 0)`;
    }
    indicatorEl.dataset.ready = "true";
    if (instant) {
      void indicatorEl.offsetWidth;
      indicatorEl.style.transition = "";
    }
  }, []);

  useLayoutEffect(() => {
    if (!hasSegmented) {
      indicatorReadyRef.current = false;
      return;
    }
    const animate = indicatorReadyRef.current;
    syncIndicator(animate);
    indicatorReadyRef.current = true;
  }, [hasSegmented, syncIndicator, activeTabId, tabIdsKey]);

  useEffect(() => {
    const navEl = segmentsRef.current;
    if (!navEl || !hasSegmented) return;
    let lastWidth = Math.round(navEl.getBoundingClientRect().width);
    const resyncIfResized = () => {
      const nextWidth = Math.round(navEl.getBoundingClientRect().width);
      if (nextWidth === lastWidth) return;
      lastWidth = nextWidth;
      syncIndicator(false);
    };
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", resyncIfResized);
      return () => window.removeEventListener("resize", resyncIfResized);
    }
    const observer = new ResizeObserver(resyncIfResized);
    observer.observe(navEl);
    return () => observer.disconnect();
  }, [hasSegmented, syncIndicator]);

  return (
    <section
      ref={screenRef}
      className={`mobile-info-screen${hasSegmented ? " is-segmented" : ""}`}
      data-mobile-chrome={chromeFlow ? "flow" : undefined}
      data-scrolled={scrolled ? "true" : undefined}
      onScroll={handleScroll}
    >
      {hasSegmented ? (
        <nav className="mobile-info-segments" aria-label={tabsAriaLabel}>
          <div ref={segmentsRef} className="mobile-info-segments-row" role="tablist" aria-label={tabsAriaLabel}>
            {tabs.map((item) => {
              const active = item.id === activeTabId;
              return (
                <button
                  key={item.id}
                  ref={(node) => { if (node) tabButtonRefs.current.set(item.id, node); else tabButtonRefs.current.delete(item.id); }}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-press="r1"
                  className={`mobile-info-seg${active ? " is-on" : ""}`}
                  onClick={() => onSelectTab(item.id)}
                >
                  <span
                    className="mobile-info-seg-inner"
                    ref={(node) => { if (node) tabInnerRefs.current.set(item.id, node); else tabInnerRefs.current.delete(item.id); }}
                  >
                    <span>{item.title}</span>
                    {item.alert ? <span className="mobile-info-seg-dot" aria-hidden="true" /> : null}
                  </span>
                </button>
              );
            })}
            <span ref={indicatorRef} className="mobile-info-seg-indicator" aria-hidden="true" />
          </div>
        </nav>
      ) : header}
      <div key={activeTabId} className={`mobile-info-body${tabMotionClass}`}>{children}</div>
    </section>
  );
}
