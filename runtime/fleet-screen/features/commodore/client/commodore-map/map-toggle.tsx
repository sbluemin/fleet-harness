import { useEffect, useRef } from "react";

import { setContextFlyout } from "../../../workspace/client/conversation/context-rail/store.js";
import { getT } from "../i18n/index.js";
import { setCommodoreMapMode, useCommodoreMapMode } from "./map-mode.js";
import { recordMapToggleOrigin } from "./map-morph.js";

/**
 * 신경망 글리프 — 대화 전환 단추와 휴대폰 막대 동작이 함께 쓴다.
 * `size`를 주면 그 크기로 서고(휴대폰 막대 22), 없으면 단추 CSS가 정한다.
 */
export function CommodoreMapGlyph({ size }: { readonly size?: number } = {}): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" aria-hidden="true">
      <circle cx="3" cy="8" r="1.6" />
      <circle cx="8" cy="3.5" r="1.6" />
      <circle cx="8" cy="12.5" r="1.6" />
      <circle cx="13" cy="8" r="1.6" />
      <path d="M4.4 7.2 6.7 4.3M4.4 8.8l2.3 2.9M9.4 4.2l2.2 2.4M9.4 11.8l2.2-2.4" />
    </svg>
  );
}

/**
 * 사령관 대화에서는 우측 카드로, 레일 없는 읽기 전용 기록에서는 머리 줄 단추로 전환한다.
 */
export function CommodoreMapToggle({ commodoreId, language, placement }: {
  readonly commodoreId: string;
  readonly language: "en" | "ko";
  readonly placement: "header" | "rail";
}) {
  const t = getT(language);
  const map = useCommodoreMapMode(commodoreId) === "map";
  const buttonRef = useRef<HTMLButtonElement>(null);
  const wasMap = useRef(map);
  // 지도가 Esc 등으로 닫혀 포커스가 지도와 함께 사라졌으면 이 단추로 돌려놓는다.
  useEffect(() => {
    const closed = wasMap.current && !map;
    wasMap.current = map;
    if (!closed) return;
    const button = buttonRef.current;
    if (!button || button.closest("[inert]") !== null) return;
    const active = document.activeElement;
    const scope = button.closest(".conversation-main") ?? button.closest(".conversation-column");
    const insideClosingMap = active instanceof Element
      && active.closest(".commodore-map-morph[data-morph-state='closing']") !== null
      && (scope === null || scope.contains(active));
    if (active === null || active === document.body || insideClosingMap) button.focus();
  }, [map]);
  const rail = placement === "rail";
  const label = t(map ? "commodore.map.toggle.chat" : "commodore.map.toggle.map");
  return (
    <>
      {!rail && <span className="commodore-map-divider" aria-hidden="true" />}
      <button
        ref={buttonRef}
        type="button"
        className={rail ? "context-rail-chip is-extra" : `right-rail-ico commodore-map-toggle${map ? " is-active" : ""}`}
        data-edge-chip={rail ? "map" : undefined}
        data-map-commodore={commodoreId}
        aria-pressed={map}
        aria-label={label}
        title={label}
        data-tip={rail ? undefined : label}
        onClick={() => {
          if (rail) setContextFlyout(null);
          if (!map) recordMapToggleOrigin(buttonRef.current, commodoreId);
          setCommodoreMapMode(commodoreId, map ? "chat" : "map");
        }}
      >
        {rail ? (
          <>
            <span className="context-rail-extra-icon"><CommodoreMapGlyph /></span>
            <span className="context-rail-extra-val">{t("commodore.edge.network")}</span>
          </>
        ) : <CommodoreMapGlyph />}
      </button>
    </>
  );
}
