import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getOwnerDocument, usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { FeatureErrorBoundary, useViewportFit } from "@fleet-console/ui/react";
import type { SidebarFooterEntryContext, SidebarFooterEntryDescriptor } from "../../shared/surface-contracts.js";
import { useFeatureRegistry } from "../../../../core/client/src/integration/feature-registry.js";

import { useConsoleState } from "../../../../core/client/src/hooks/use-store.js";
import { useT } from "../../../../core/client/src/i18n/index.js";
import type { ConsoleState } from "../../../../core/client/src/integration/types.js";
import { ConsoleHelpMenu, useSideSubmenuGroup, useStandingAway } from "../../../../core/client/src/chrome/components/command-band-system-cluster.js";
import { ConsoleUpdateNotice } from "../../../../core/client/src/chrome/components/update-notice-bubble.js";
import { SettingsButton } from "../../../../core/client/src/chrome/toolbar/settings-button.js";
import { ENABLED_MENU_ITEM_SELECTOR } from "../../../../core/client/src/chrome/components/use-menu-button-keyboard.js";
import { ArchiveMenuItem } from "../archive/archive-entry.js";
import { DESKTOP_BRAND_MARK_ATTRIBUTE } from "@fleet-console/protocol/desktop/brand";
import "./conversation-dock.css";

/**
 * 대화 화면의 하단 줄 — 아바타의 앱 메뉴와 선언형 플러그인 요약을 둔다.
 * 콘솔 전환은 위 공용 섹션이 맡고, 앱 메뉴에는 도움말·설정이 남는다.
 */
function SidebarFooterEntries({ popoverAnchorRef }: SidebarFooterEntryContext) {
  const registry = useFeatureRegistry();
  // 옛 Band 기여도 버리지 않고 이 호환 경로로 받는다.
  const sidebarFooterEntries = useMemo<readonly SidebarFooterEntryDescriptor[]>(() => [...registry.sidebarFooterEntries, ...registry.commandBandEntries.map((entry) => ({ id: entry.id, render: (_context: SidebarFooterEntryContext) => entry.render() }))], [registry.sidebarFooterEntries, registry.commandBandEntries]);
  const fill = sidebarFooterEntries.filter((entry) => entry.layout === "fill");
  const compat = useMemo(() => sidebarFooterEntries.filter((entry) => entry.layout !== "fill"), [sidebarFooterEntries]);
  if (!fill.length) return <SidebarFooterContent entries={compat} popoverAnchorRef={popoverAnchorRef} centered />;
  return <div className="sidebar-footer-entries has-fill">{fill.map((entry) => {
    const Render = entry.render;
    return <FeatureErrorBoundary key={entry.id} fallback={null}><span className="sidebar-footer-entry-fill"><Render popoverAnchorRef={popoverAnchorRef} /></span></FeatureErrorBoundary>;
  })}<SidebarFooterContent entries={compat} popoverAnchorRef={popoverAnchorRef} centered={false} /></div>;
}

function SidebarFooterContent({ entries, popoverAnchorRef, centered }: SidebarFooterEntryContext & { readonly entries: readonly SidebarFooterEntryDescriptor[]; readonly centered: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = ref.current;
    const content = root?.firstElementChild;
    const dock = root?.closest(".conversation-dock");
    if (!root || !(content instanceof HTMLElement) || !dock) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      // 폭이 모자라면 플러그인이 표시한 칸을 오른쪽부터 하나씩 숨긴다. 첫 칸은 남겨 요약이 통째로 사라지지 않게 한다.
      const units = Array.from(content.querySelectorAll<HTMLElement>("[data-sidebar-footer-unit]"));
      for (const unit of units) delete unit.dataset.sidebarFooterDropped;
      for (let index = units.length - 1; index > 0 && content.getBoundingClientRect().width > root.clientWidth; index -= 1) {
        units[index]!.dataset.sidebarFooterDropped = "";
      }
      // 사이드바 전체의 가운데를 겨누되, 아바타와 겹치는 폭이면 기존 오른쪽 안전 칸 시작으로 물러난다.
      const dockRect = dock.getBoundingClientRect();
      const centeredLeft = dockRect.left + (dockRect.width - content.getBoundingClientRect().width) / 2;
      const offset = centered ? Math.max(0, centeredLeft - root.getBoundingClientRect().left) : 0;
      content.style.setProperty("--sidebar-footer-offset", `${offset}px`);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const resize = new ResizeObserver(schedule);
    resize.observe(root); resize.observe(content); resize.observe(dock);
    const mutation = new MutationObserver(schedule);
    mutation.observe(content, { childList: true, subtree: true, characterData: true });
    document.fonts?.addEventListener("loadingdone", schedule);
    measure();
    return () => { resize.disconnect(); mutation.disconnect(); document.fonts?.removeEventListener("loadingdone", schedule); if (frame) cancelAnimationFrame(frame); };
  }, [entries, centered]);
  if (!entries.length) return null;
  return <div className="sidebar-footer-entries" ref={ref}><span className="sidebar-footer-entries-content">{entries.map((entry) => {
    const Render = entry.render;
    return <FeatureErrorBoundary key={entry.id} fallback={null}><Render popoverAnchorRef={popoverAnchorRef} /></FeatureErrorBoundary>;
  })}</span></div>;
}

export function ConversationSideBarBottom({ connection }: { readonly connection: ConsoleState["connection"] }) {
  const t = useT();
  const state = useConsoleState();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverAnchorRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useViewportFit(menuRef, open);
  const name = state.consoleName || window.location.hostname;
  const label = t("chrome.system.menu");
  const dockAnchorRefs = useMemo(() => [rootRef] as const, []);
  usePopupDismiss({
    open,
    surfaceRef: menuRef,
    anchorRefs: dockAnchorRefs,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      if (reason === "outside") {
        const target = event?.target instanceof Element ? event.target : null;
        if (target?.closest('[role="dialog"], [role="alertdialog"]')) return;
      }
      setOpen(false);
      if (reason === "escape") triggerRef.current?.focus({ preventScroll: true });
    },
  });
  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      menuRef.current?.querySelector<HTMLElement>(ENABLED_MENU_ITEM_SELECTOR)?.focus();
    });
    const doc = getOwnerDocument(menuRef.current) ?? document;
    const handleKey = (event: KeyboardEvent) => {
      if (menuRef.current?.querySelector('[aria-expanded="true"]') || (event.target instanceof Node && !rootRef.current?.contains(event.target))) return;
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const target = event.target;
      if (
        target instanceof Element
        && menuRef.current?.contains(target) === true
        && target.closest(ENABLED_MENU_ITEM_SELECTOR) === null
      ) return;
      const items = [...(menuRef.current?.querySelectorAll<HTMLElement>(ENABLED_MENU_ITEM_SELECTOR) ?? [])];
      if (items.length === 0) return;
      event.preventDefault();
      const currentIndex = items.findIndex((item) => item === doc.activeElement);
      const nextIndex = event.key === "Home" || (event.key === "ArrowDown" && currentIndex === items.length - 1)
        ? 0
        : event.key === "End" || (event.key === "ArrowUp" && currentIndex <= 0)
          ? items.length - 1
          : event.key === "ArrowDown" ? currentIndex + 1 : currentIndex - 1;
      items[nextIndex]?.focus();
    };
    doc.addEventListener("keydown", handleKey);
    return () => {
      window.cancelAnimationFrame(frame);
      doc.removeEventListener("keydown", handleKey);
    };
  }, [open]);
  // 집에서 잘 붙어 있는 상태는 말할 것이 없다. 초록 점은 다른 호스트에 서 있을 때(호스트 칩의 is-away와 같은 판정)만,
  // 끊김·재연결 점은 어디서든 그대로 낸다.
  const standingAway = useStandingAway();
  const showStatus = connection !== "live" || standingAway;
  // 계정 전환·도움말처럼 옆 판은 한 번에 하나만. 부모가 이 상태를 갖고 두 항목에 넘긴다.
  const sideSubmenus = useSideSubmenuGroup();
  return (
    <div className="conversation-dock" role="group" aria-label={t("conversation.side.systemAria")}>
      <div className="conversation-dock-host" ref={rootRef}>
        {/* 앱 메뉴 문은 Desktop 진입 화면의 착지점(선택 계약)이기도 하다 — 엠블럼·워드마크를 걷은 뒤에도 진입 전환이 닻을 찾느라
            상한(2초)까지 기다리지 않게 이 문이 표식 닻을 진다. 워드마크 닻은 없다(표식만 있는 착지). */}
        <button ref={triggerRef} type="button" className="conversation-dock-avatar" aria-label={label} title={label} {...{ [DESKTOP_BRAND_MARK_ATTRIBUTE]: "" }}
          aria-haspopup="menu" aria-expanded={open} aria-controls="conversation-host-menu" onClick={() => setOpen((value) => !value)}>
          <span aria-hidden="true">{Array.from(name.trim())[0]?.toLocaleUpperCase() || "F"}</span>
          {showStatus ? <span className="conversation-dock-status" data-connection={connection} aria-hidden="true" /> : null}
        </button>
        {/* 설정의 aria-labelledby 닻은 닫혀 있을 때도 남긴다. 닫힌 닻은 열린 오버레이가 아니므로 메뉴 역할은 열렸을 때만 단다.
            다시 열면 자식 메뉴는 닫힌 상태로 시작한다. */}
        <div key={String(open)} ref={menuRef} id="conversation-host-menu" className="conversation-dock-menu" role={open ? "menu" : undefined} aria-label={label} hidden={!open}>
          <ArchiveMenuItem onBeforeOpen={() => { setOpen(false); triggerRef.current?.focus({ preventScroll: true }); }} />
          <div className="conversation-dock-divider" role="separator" />
          <ConsoleHelpMenu menuItem sideSubmenuGroup={sideSubmenus} />
          <div className="conversation-dock-settings" onClick={() => setOpen(false)}><SettingsButton menuItem /></div>
        </div>
        {/* 새 버전 말풍선은 메뉴 밖에서 이 버튼을 가리킨다. 메뉴 안에 두면 닫힌 메뉴와 함께 숨는다. */}
        <ConsoleUpdateNotice suppressed={open} onEscape={() => triggerRef.current?.focus({ preventScroll: true })} />
      </div>
      <span className="conversation-dock-popover-anchor" ref={popoverAnchorRef} aria-hidden="true" />
      <SidebarFooterEntries popoverAnchorRef={popoverAnchorRef} />
    </div>
  );
}
