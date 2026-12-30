import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { getConsoleAreaRect, getFixedOrigin } from "@fleet-console/ui/console-area";
import { MenuCheckGlyph, ChevronGlyph } from "@fleet-console/ui/react";
import {
  PopupPortal,
  getOwnerWindow,
  usePopupDismiss,
  usePopupLayer,
  usePopupLayerId,
} from "@fleet-console/ui/popup-layer";
import { useT } from "../../../../core/client/src/i18n/index.js";
import { MAX_SIDEBAR_SECTION_NAME } from "@fleet-console/protocol/features/workbench/shared/sidebar";
import { restoreContextMenuFocus, useContextMenuKeyboard } from "@fleet-console/ui/context-menu-keyboard";
import { PlusIcon, SectionMoveIcon } from "./sidebar-menu-icons.js";
import { anchorElementAt, scrollMovesAnchor } from "@fleet-console/ui/anchored-scroll-dismissal";
import "./commodore-sidebar-sections.css";

/**
 * 좁은 열의 섹션 구분선 — 이름은 그리지 않고(보조 기술에만 이름을 알린다) 누르면 펼친 열의 머리와 같은 접힘을 바꾼다.
 * 접힌 섹션은 선 가운데 행 수만 남기고, 호버·포커스에서 펼친 머리처럼 수 대신 셰브런을 보인다.
 */
export function CompactSectionRule({ name, collapsed, count, dropId, onToggle }: {
  readonly name: string;
  readonly collapsed: boolean;
  readonly count: number;
  readonly dropId: string;
  readonly onToggle: () => void;
}) {
  return <button type="button" className="workbench-sidebar-section-rule" data-sidebar-section-drop={dropId} data-keep-objective-active=""
    aria-label={name} aria-expanded={!collapsed} onClick={onToggle}>
    <span className="workbench-sidebar-section-rule-mark" aria-hidden="true">
      {collapsed ? <span className="workbench-sidebar-section-count">{count}</span> : null}
      <ChevronGlyph direction={collapsed ? "right" : "down"} className="workbench-sidebar-section-chevron" />
    </span>
  </button>;
}

/** 섹션 머리의 이름 입력. */
export function SectionNameInput({ name, onDone }: { readonly name: string; readonly onDone: (value: string | undefined, viaKey: boolean) => void }) {
  const t = useT();
  const [value, setValue] = useState(name);
  const input = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const done = useRef(false);
  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }); input.current?.select(); }, []);
  const finish = (save: boolean, viaKey: boolean) => { if (!done.current) { done.current = true; onDone(save ? value.trim().slice(0, MAX_SIDEBAR_SECTION_NAME) : undefined, viaKey); } };
  return <input ref={input} className="workbench-sidebar-section-name" value={value} aria-label={t("sidebar.commodoreSection.rename")}
    onChange={(event) => setValue(event.target.value)} onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
    onContextMenu={(event) => event.stopPropagation()} onBlur={() => finish(true, false)}
    onKeyDown={(event) => {
      if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter" || event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(event.key === "Enter", true); }
    }} />;
}

/** 섹션과 행 메뉴의 항목. */
export function MenuItem({ icon, children, onClick, disabled, danger, checked, title }: { readonly icon: ReactNode; readonly children: ReactNode; readonly onClick?: () => void; readonly disabled?: boolean; readonly danger?: boolean; readonly checked?: boolean; readonly title?: string }) {
  return <button type="button" title={title} role={checked === undefined ? "menuitem" : "menuitemcheckbox"} aria-checked={checked} className={`theater-menu-item${danger ? " theater-menu-forget" : ""}`} disabled={disabled} onClick={onClick}>
    <span className="theater-menu-check" aria-hidden="true">{checked ? <MenuCheckGlyph /> : icon}</span><span className="theater-menu-label">{children}</span>
  </button>;
}

/** 섹션·행·칩 메뉴가 서는 오버레이. */
export function SectionMenu({ anchor, opener, focusFirst, label, children, onClose, dialog }: { readonly dialog?: boolean; readonly anchor: DOMRect; readonly focusFirst: boolean; readonly opener: HTMLElement | null; readonly label: string; readonly children: ReactNode; readonly onClose: () => void }) {
  const menu = useRef<HTMLDivElement>(null);
  const anchorElementRef = useRef<Element | null>(null);
  const returnFocusRef = useRef(opener);
  returnFocusRef.current = opener;
  const id = useId();
  const layerId = usePopupLayerId();
  const popup = usePopupLayer();
  const [position, setPosition] = useState({ left: anchor.left, top: anchor.bottom });
  useContextMenuKeyboard({ open: true, menuSelector: `[data-section-menu="${CSS.escape(id)}"]`, returnFocusRef, focusFirst, onEscape: onClose });
  useLayoutEffect(() => {
    const node = menu.current;
    if (!node) return;
    const win = getOwnerWindow(node) ?? window;
    const area = getConsoleAreaRect(win);
    const origin = getFixedOrigin(node);
    if (dialog) node.focus({ preventScroll: true });
    const rect = node.getBoundingClientRect();
    setPosition({
      left: Math.max(area.left + 8, Math.min(anchor.left, area.right - rect.width - 8)) - origin.x,
      top: Math.max(area.top + 8, Math.min(anchor.bottom, area.bottom - rect.height - 8)) - origin.y,
    });
  }, [anchor]);
  useEffect(() => {
    anchorElementRef.current = anchorElementAt(anchor, menu.current?.parentElement, popup?.screenDocument ?? document);
  }, [anchor, popup]);
  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: menu,
    dismissOnOutsidePointer: true,
    dismissOnEscape: true,
    dismissOnBlur: true,
    dismissOnResize: true,
    dismissOnScroll: (event) => scrollMovesAnchor(event, anchor, anchorElementRef.current, menu.current),
    outsidePolicy: "cascade",
    onDismiss: (reason) => {
      onClose();
      if (reason === "escape") {
        restoreContextMenuFocus(returnFocusRef.current, menu.current?.ownerDocument ?? popup?.getPopupDocument() ?? null, popup?.screenDocument ?? document);
      }
    },
  });
  return (
    <PopupPortal open layerId={layerId} mode="modal">
      <div className="group-context-menu-overlay workbench-sidebar-section-menu-overlay" role="presentation" onPointerDown={(event) => event.stopPropagation()} onContextMenu={(event) => event.preventDefault()}>
        <div ref={menu} data-section-menu={id} role={dialog ? "dialog" : "menu"} tabIndex={dialog ? -1 : undefined} aria-label={label} className="theater-menu workbench-sidebar-section-menu" style={{ position: "fixed", ...position }} onPointerDown={(event) => event.stopPropagation()}>{children}</div>
      </div>
    </PopupPortal>
  );
}

export function CommodoreSectionMoveMenu({ rowId, controller, onClose }: { readonly rowId: string; readonly controller: {
  readonly layout: { readonly sections: readonly { readonly id: string; readonly name: string }[]; readonly membership: Readonly<Record<string, string>> };
  readonly run: (command: { readonly op: "move"; readonly rowId: string; readonly sectionId: string | null }) => unknown;
  readonly create: (input: { readonly rowId: string }) => unknown;
}; readonly onClose: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [focusFirst, setFocusFirst] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const id = useId();
  useContextMenuKeyboard({ open, menuSelector: `[data-section-submenu="${CSS.escape(id)}"]`, returnFocusRef: trigger, focusFirst, onEscape: () => { setOpen(false); trigger.current?.focus(); } });
  usePopupDismiss({
    open,
    surfaceRef: menu,
    anchorRefs: [trigger],
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    onDismiss: () => {
      setOpen(false);
      trigger.current?.focus();
    },
  });
  useLayoutEffect(() => {
    const triggerNode = trigger.current;
    const menuNode = menu.current;
    if (!open || !triggerNode || !menuNode) return;
    const win = getOwnerWindow(menuNode) ?? getOwnerWindow(triggerNode) ?? window;
    const area = getConsoleAreaRect(win);
    const origin = getFixedOrigin(menuNode);
    const anchor = triggerNode.getBoundingClientRect(), rect = menuNode.getBoundingClientRect();
    const winLeft = Math.max(area.left + 8, anchor.right + rect.width + 8 > area.right ? anchor.left - rect.width : anchor.right);
    const winTop = Math.max(area.top + 8, Math.min(anchor.top, area.bottom - rect.height - 8));
    setPosition({ left: winLeft - origin.x, top: winTop - origin.y });
  }, [open, controller.layout.sections.length]);
  const move = (sectionId: string | null) => { onClose(); void controller.run({ op: "move", rowId, sectionId }); };
  const current = controller.layout.membership[rowId] ?? null;
  return <div className="workbench-sidebar-section-move" onPointerEnter={() => { setFocusFirst(false); setOpen(true); }} onPointerLeave={() => setOpen(false)}>
    <button ref={trigger} type="button" role="menuitem" className="theater-menu-item" aria-haspopup="menu" aria-expanded={open}
      onClick={(event) => { setFocusFirst(event.detail === 0); setOpen(true); }} onKeyDown={(event) => { if (event.key === "ArrowRight") { event.preventDefault(); event.stopPropagation(); setFocusFirst(true); setOpen(true); } }}>
      <span className="theater-menu-check" aria-hidden="true"><SectionMoveIcon /></span>
      <span className="theater-menu-label">{t("sidebar.commodoreSection.move")}</span><ChevronGlyph direction="right" />
    </button>
    {open ? <div ref={menu} data-section-submenu={id} className="theater-menu workbench-sidebar-section-submenu" role="menu" aria-label={t("sidebar.commodoreSection.move")} style={{ position: "fixed", ...position }}
      onKeyDown={(event) => { if (event.key === "ArrowLeft") { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); } }}>
      {[...controller.layout.sections, { id: null, name: t("sidebar.commodoreSection.none") }].map((section) => <button type="button" role="menuitemradio" aria-checked={current === section.id} key={section.id ?? "none"} className="theater-menu-item" onClick={() => move(section.id)}>
        <span className="theater-menu-check" aria-hidden="true">{current === section.id ? <MenuCheckGlyph /> : null}</span><span className="theater-menu-label">{section.name}</span>
      </button>)}
      <div className="theater-menu-divider" role="separator" />
      <MenuItem icon={<PlusIcon />} onClick={() => { onClose(); void controller.create({ rowId }); }}>{t("sidebar.commodoreSection.create")}</MenuItem>
    </div> : null}
  </div>;
}
