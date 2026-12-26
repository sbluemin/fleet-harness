import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { getConsoleAreaRect, getFixedOrigin } from "@fleet-console/ui/console-area";
import { MenuCheckGlyph, ChevronGlyph, ConfirmDialog } from "@fleet-console/ui/react";
import {
  PopupPortal,
  getOwnerWindow,
  usePopupDismiss,
  usePopupLayer,
  usePopupLayerId,
} from "@fleet-console/ui/popup-layer";
import { useT } from "../../../../core/client/src/i18n/index.js";
import { useCommodoreSidebarCommands } from "../../../commodore/client/sidebar-sections.js";
import { MAX_SIDEBAR_SECTION_NAME, type CommodoreSidebarCommand, type CommodoreSidebarSection } from "@fleet-console/protocol/features/commodore/shared/contracts/sidebar-layout";
import { useLongPress } from "../long-press.js";
import { restoreContextMenuFocus, useContextMenuKeyboard } from "./context-menu-keyboard.js";
import { useSideBarContentCompact } from "./objective-records-side-bar-store.js";
import { PencilIcon, PlusIcon, SectionMoveIcon, TrashIcon } from "./sidebar-menu-icons.js";
import { anchorElementAt, scrollMovesAnchor } from "../anchored-scroll-dismissal.js";
import "./commodore-sidebar-sections.css";

export function useCommodoreSidebarSections() {
  const commands = useCommodoreSidebarCommands();
  const [editing, setEditing] = useState<string | null>(null);
  const t = useT();
  const create = async (input: { rowId?: string; afterId?: string }) => {
    const result = await commands.run({ op: "create", name: t("sidebar.commodoreSection.defaultName"), ...input });
    if (result?.createdSectionId) setEditing(result.createdSectionId);
  };
  return { ...commands, editing, setEditing, create };
}
export type SidebarSectionsController = ReturnType<typeof useCommodoreSidebarSections>;

export function CommodoreSidebarSection({ id, controller, count, children, dropTarget }: {
  readonly id: string | null;
  readonly controller: SidebarSectionsController;
  readonly count: number;
  readonly children: ReactNode;
  readonly dropTarget: boolean;
}) {
  const t = useT();
  // 좁은 열은 섹션 이름·안내 문구 없이 가는 구분선으로만 섹션을 가르고, 그 구분선이 펼친 열과 같은 접힘을 켜고 끈다.
  const compact = useSideBarContentCompact();
  const section = controller.layout.sections.find((row) => row.id === id);
  const name = section?.name ?? t("sidebar.commodoreSection.none");
  const collapsed = section?.collapsed ?? controller.layout.unsectionedCollapsed;
  const toggle = () => { void controller.run({ op: "collapse", sectionId: id, collapsed: !collapsed }); };
  const header = useRef<HTMLButtonElement>(null);
  const restoreNameFocus = useRef(false);
  useLayoutEffect(() => {
    if (restoreNameFocus.current && controller.editing !== id && !controller.busy) {
      restoreNameFocus.current = false;
      header.current?.focus({ preventScroll: true });
    }
  }, [controller.editing, controller.busy, id]);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [menuFocusFirst, setMenuFocusFirst] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const openMenu = (anchor: DOMRect, focusFirst = false) => { setMenuFocusFirst(focusFirst); if (section) setMenu(anchor); };
  const longPress = useLongPress<HTMLButtonElement>((element) => openMenu(element.getBoundingClientRect()));
  const closeMenu = () => { setMenu(null); header.current?.focus({ preventScroll: true }); };
  const index = controller.layout.sections.findIndex((row) => row.id === id);
  const action = (command: CommodoreSidebarCommand) => { closeMenu(); void controller.run(command); };
  return <li className={`workspace-commodore-section${dropTarget ? " is-drop-target" : ""}`} data-sidebar-section={id ?? ""}>
    {compact ? <CompactSectionRule name={name} collapsed={collapsed} count={count} dropId={id ?? ""} busy={controller.busy} onToggle={toggle} />
      : section && controller.editing === id ? <SectionNameInput name={name} onDone={(value, viaKey) => {
      restoreNameFocus.current = viaKey;
      controller.setEditing(null);
      if (value && value !== name) void controller.run({ op: "rename", sectionId: section.id, name: value });
    }} /> : <button ref={header} type="button" className={`workspace-commodore-section-head${menu && section ? " is-menu-target" : ""}`} data-sidebar-section-drop={id ?? ""}
      data-keep-objective-active="" aria-expanded={!collapsed} aria-disabled={controller.busy} title={name}
      onClick={toggle}
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); if (!longPress.claimContextMenu(event)) openMenu(new DOMRect(event.clientX, event.clientY, 0, 0)); }}
      onPointerDown={longPress.onPointerDown} onPointerMove={longPress.onPointerMove} onPointerUp={longPress.onPointerUp} onPointerCancel={longPress.onPointerCancel}
      onKeyDown={(event) => {
        if (section && event.key === "F2") { event.preventDefault(); controller.setEditing(section.id); }
        if (event.key === "ContextMenu" || event.shiftKey && event.key === "F10") { event.preventDefault(); openMenu(event.currentTarget.getBoundingClientRect(), true); }
      }}>
      <span className="workspace-commodore-section-label">{name}</span>
      {collapsed ? <span className="workspace-commodore-section-count">{count}</span> : null}
      <ChevronGlyph direction={collapsed ? "right" : "down"} className="workspace-commodore-section-chevron" />
    </button>}
    {!collapsed ? <ol className="workspace-commodore-section-rows">
      {count ? children : <li className="workspace-commodore-section-empty" data-sidebar-section-drop={id ?? ""} aria-hidden={compact ? true : undefined}>{compact ? null : t("sidebar.commodoreSection.empty")}</li>}
    </ol> : null}
    {menu && section ? <SectionMenu anchor={menu} focusFirst={menuFocusFirst} opener={header.current} label={t("sidebar.commodoreSection.actions", { name })} onClose={closeMenu}>
      <MenuItem icon={<PencilIcon />} onClick={() => { closeMenu(); controller.setEditing(section.id); }}>{t("sidebar.commodoreSection.rename")}</MenuItem>
      <MenuItem icon={<ChevronGlyph direction="up" />} disabled={index === 0 || controller.busy} onClick={() => action({ op: "reorder", sectionId: section.id, direction: "up" })}>{t("sidebar.commodoreSection.up")}</MenuItem>
      <MenuItem icon={<ChevronGlyph direction="down" />} disabled={index === controller.layout.sections.length - 1 || controller.busy} onClick={() => action({ op: "reorder", sectionId: section.id, direction: "down" })}>{t("sidebar.commodoreSection.down")}</MenuItem>
      <MenuItem icon={<PlusIcon />} disabled={controller.busy} onClick={() => { closeMenu(); void controller.create({ afterId: section.id }); }}>{t("sidebar.commodoreSection.createBelow")}</MenuItem>
      <div className="theater-menu-divider" role="separator" />
      <MenuItem icon={<TrashIcon />} danger onClick={() => { setMenu(null); setDeleting(true); }}>{t("sidebar.commodoreSection.deleteMenu")}</MenuItem>
    </SectionMenu> : null}
    {deleting && section ? <SectionDeleteDialog section={section} controller={controller} onClose={() => {
      setDeleting(false);
      requestAnimationFrame(() => {
        const target = header.current ?? document.querySelector<HTMLElement>(".objective-records-side-bar :is(.workspace-commodore-section-head, .side-bar-theater-activate)");
        target?.focus({ preventScroll: true });
      });
    }} /> : null}
  </li>;
}

/**
 * 좁은 열의 섹션 구분선 — 이름은 그리지 않고(보조 기술에만 이름을 알린다) 누르면 펼친 열의 머리와 같은 접힘을 바꾼다.
 * 접힌 섹션은 선 가운데 행 수만 남기고, 호버·포커스에서 펼친 머리처럼 수 대신 셰브런을 보인다. 통합 사이드바의 섹션도 같은 선을 쓴다.
 */
export function CompactSectionRule({ name, collapsed, count, dropId, busy, onToggle }: {
  readonly name: string;
  readonly collapsed: boolean;
  readonly count: number;
  readonly dropId: string;
  readonly busy?: boolean;
  readonly onToggle: () => void;
}) {
  return <button type="button" className="workspace-commodore-section-rule" data-sidebar-section-drop={dropId} data-keep-objective-active=""
    aria-label={name} aria-expanded={!collapsed} aria-disabled={busy || undefined} onClick={onToggle}>
    <span className="workspace-commodore-section-rule-mark" aria-hidden="true">
      {collapsed ? <span className="workspace-commodore-section-count">{count}</span> : null}
      <ChevronGlyph direction={collapsed ? "right" : "down"} className="workspace-commodore-section-chevron" />
    </span>
  </button>;
}

/** 통합 사이드바의 섹션 머리에서도 같은 이름 입력을 쓴다. */
export function SectionNameInput({ name, onDone }: { readonly name: string; readonly onDone: (value: string | undefined, viaKey: boolean) => void }) {  const t = useT();
  const [value, setValue] = useState(name);
  const input = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const done = useRef(false);
  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }); input.current?.select(); }, []);
  const finish = (save: boolean, viaKey: boolean) => { if (!done.current) { done.current = true; onDone(save ? value.trim().slice(0, MAX_SIDEBAR_SECTION_NAME) : undefined, viaKey); } };
  return <input ref={input} className="workspace-commodore-section-name" value={value} aria-label={t("sidebar.commodoreSection.rename")}
    onChange={(event) => setValue(event.target.value)} onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
    onContextMenu={(event) => event.stopPropagation()} onBlur={() => finish(true, false)}
    onKeyDown={(event) => {
      if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter" || event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(event.key === "Enter", true); }
    }} />;
}

/** 통합 사이드바의 섹션·행 메뉴 항목도 같은 모양으로 그린다. */
export function MenuItem({ icon, children, onClick, disabled, danger, checked, title }: { readonly icon: ReactNode; readonly children: ReactNode; readonly onClick?: () => void; readonly disabled?: boolean; readonly danger?: boolean; readonly checked?: boolean; readonly title?: string }) {
  return <button type="button" title={title} role={checked === undefined ? "menuitem" : "menuitemcheckbox"} aria-checked={checked} className={`theater-menu-item${danger ? " theater-menu-forget" : ""}`} disabled={disabled} onClick={onClick}>
    <span className="theater-menu-check" aria-hidden="true">{checked ? <MenuCheckGlyph /> : icon}</span><span className="theater-menu-label">{children}</span>
  </button>;
}

/** 통합 사이드바의 섹션·행·칩 메뉴도 같은 오버레이 자리에 둔다. */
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
      <div className="group-context-menu-overlay workspace-commodore-section-menu-overlay" role="presentation" onPointerDown={(event) => event.stopPropagation()} onContextMenu={(event) => event.preventDefault()}>
        <div ref={menu} data-section-menu={id} role={dialog ? "dialog" : "menu"} tabIndex={dialog ? -1 : undefined} aria-label={label} className="theater-menu workspace-commodore-section-menu" style={{ position: "fixed", ...position }} onPointerDown={(event) => event.stopPropagation()}>{children}</div>
      </div>
    </PopupPortal>
  );
}

export function CommodoreSectionMoveMenu({ rowId, controller, onClose }: { readonly rowId: string; readonly controller: {
  readonly layout: { readonly sections: readonly { readonly id: string; readonly name: string }[]; readonly membership: Readonly<Record<string, string>> };
  readonly busy: boolean;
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
  return <div className="workspace-commodore-section-move" onPointerEnter={() => { setFocusFirst(false); setOpen(true); }} onPointerLeave={() => setOpen(false)}>
    <button ref={trigger} type="button" role="menuitem" className="theater-menu-item" aria-haspopup="menu" aria-expanded={open} disabled={controller.busy}
      onClick={(event) => { setFocusFirst(event.detail === 0); setOpen(true); }} onKeyDown={(event) => { if (event.key === "ArrowRight") { event.preventDefault(); event.stopPropagation(); setFocusFirst(true); setOpen(true); } }}>
      <span className="theater-menu-check" aria-hidden="true"><SectionMoveIcon /></span>
      <span className="theater-menu-label">{t("sidebar.commodoreSection.move")}</span><ChevronGlyph direction="right" />
    </button>
    {open ? <div ref={menu} data-section-submenu={id} className="theater-menu workspace-commodore-section-submenu" role="menu" aria-label={t("sidebar.commodoreSection.move")} style={{ position: "fixed", ...position }}
      onKeyDown={(event) => { if (event.key === "ArrowLeft") { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); } }}>
      {[...controller.layout.sections, { id: null, name: t("sidebar.commodoreSection.none") }].map((section) => <button type="button" role="menuitemradio" aria-checked={current === section.id} key={section.id ?? "none"} className="theater-menu-item" onClick={() => move(section.id)}>
        <span className="theater-menu-check" aria-hidden="true">{current === section.id ? <MenuCheckGlyph /> : null}</span><span className="theater-menu-label">{section.name}</span>
      </button>)}
      <div className="theater-menu-divider" role="separator" />
      <MenuItem icon={<PlusIcon />} onClick={() => { onClose(); void controller.create({ rowId }); }}>{t("sidebar.commodoreSection.create")}</MenuItem>
    </div> : null}
  </div>;
}

function SectionDeleteDialog({ section, controller, onClose }: { readonly section: CommodoreSidebarSection; readonly controller: SidebarSectionsController; readonly onClose: () => void }) {
  const t = useT();
  return <ConfirmDialog question={t("sidebar.commodoreSection.deleteQuestion", { name: section.name })} cancelLabel={t("sidebar.commodore.cancel")} confirmLabel={t("sidebar.commodoreSection.delete")} danger busy={controller.busy} error={controller.error ? t("sidebar.commodoreSection.error") : null} onCancel={() => { if (!controller.busy) onClose(); }} onConfirm={() => { void controller.run({ op: "delete", sectionId: section.id, confirm: true }).then((result) => { if (result) onClose(); }); }} />;
}
