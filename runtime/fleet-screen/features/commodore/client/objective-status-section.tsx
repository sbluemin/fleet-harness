import { useEffect, useState, type ReactNode } from "react";
import type { ObjectivePanelSectionKey as PanelSectionKey } from "./commodore-objective-panel-store.js";
import { prefersReducedMotion } from "./motion.js";
import "./objective-status-section.css";

const ACCORDION_CLOSE_MS = 220;

const SectionChevronGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4.2 6.2 8 10l3.8-3.8" />
  </svg>
);

/** 상태별 섹션(시작 전 / 완료 됨) — 절제된 좌측 정렬 토글과 독립 접기·펼치기 전환 래퍼. */
export function ObjectiveStatusSection({
  section,
  idBase,
  label,
  open,
  onToggle,
  action,
  children,
}: {
  readonly section: PanelSectionKey | (string & {});
  readonly idBase: string;
  readonly label: string;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  const toggleId = `${idBase}-${section}-toggle`;
  const bodyId = `${idBase}-${section}-body`;

  return (
    <section
      className="commodore-objective-panel-section"
      data-objective-panel-section={section}
      aria-labelledby={toggleId}
    >
      <div className="commodore-objective-panel-section-head">
        <button
          id={toggleId}
          type="button"
          className="commodore-objective-panel-section-toggle"
          data-objective-panel-section-toggle={section}
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={onToggle}
        >
          <span className="commodore-objective-panel-section-label">{label}</span>
          <span
            className={`commodore-objective-panel-section-chevron${open ? " is-open" : ""}`}
            aria-hidden="true"
          >
            <SectionChevronGlyph />
          </span>
        </button>
        {action}
      </div>
      <ObjectiveSectionFold id={bodyId} open={open}>
        <div className="commodore-objective-panel-section-items">
          {children}
        </div>
      </ObjectiveSectionFold>
    </section>
  );
}

/** 섹션과 제독 작전 행이 함께 쓰는 접기. 접히면 내용을 걷고, 펼칠 때 높이를 이어 움직인다. */
export function ObjectiveSectionFold({
  id,
  open,
  children,
}: {
  readonly id: string;
  readonly open: boolean;
  readonly children: ReactNode;
}) {
  const [mounted, setMounted] = useState(open);
  const [expanded, setExpanded] = useState(open);
  useEffect(() => {
    if (open) {
      if (!mounted) {
        setMounted(true);
        if (prefersReducedMotion() || typeof requestAnimationFrame === "undefined") {
          setExpanded(true);
        }
        return;
      }
      if (expanded) return;
      if (prefersReducedMotion() || typeof requestAnimationFrame === "undefined") {
        setExpanded(true);
        return;
      }
      let frame2 = 0;
      const frame1 = requestAnimationFrame(() => {
        frame2 = requestAnimationFrame(() => {
          setExpanded(true);
        });
      });
      return () => {
        cancelAnimationFrame(frame1);
        if (frame2 !== 0) cancelAnimationFrame(frame2);
      };
    }
    setExpanded(false);
    if (!mounted) return;
    if (prefersReducedMotion()) {
      setMounted(false);
      return;
    }
    const timer = setTimeout(() => {
      setMounted(false);
    }, ACCORDION_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [open, mounted, expanded]);

  return (
    <div
      id={id}
      className={`commodore-objective-panel-section-fold${expanded ? " is-open" : ""}`}
      hidden={!mounted || undefined}
      aria-hidden={!open || undefined}
      onTransitionEnd={(event) => {
        if (!open && event.target === event.currentTarget && event.propertyName === "grid-template-rows") {
          setMounted(false);
        }
      }}
    >
      {mounted ? (
        <div className="commodore-objective-panel-section-fold-inner">
          {children}
        </div>
      ) : null}
    </div>
  );
}
