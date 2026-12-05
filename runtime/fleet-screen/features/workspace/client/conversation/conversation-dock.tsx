import { useEffect, useMemo, useRef, useState } from "react";
import { getOwnerDocument, usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { ChevronGlyph, FeatureErrorBoundary, useViewportFit } from "@fleet-console/ui/react";
import { DESKTOP_BRAND_MARK_ATTRIBUTE } from "@fleet-console/protocol/desktop/brand";
import type { SidebarFooterEntryContext, SidebarFooterEntryDescriptor } from "../../shared/surface-contracts.js";
import { useFeatureRegistry } from "../../../../core/client/src/integration/feature-registry.js";
import { useConsoleState } from "../../../../core/client/src/hooks/use-store.js";
import { useT, type CoreMessageKey } from "../../../../core/client/src/i18n/index.js";
import type { ConsoleState } from "../../../../core/client/src/integration/types.js";
import { ConsoleHelpMenu, useSideSubmenuGroup } from "../../../../core/client/src/chrome/components/command-band-system-cluster.js";
import { ConsoleUpdateNotice } from "../../../../core/client/src/chrome/components/update-notice-bubble.js";
import { SettingsButton } from "../../../../core/client/src/chrome/toolbar/settings-button.js";
import { ENABLED_MENU_ITEM_SELECTOR } from "../../../../core/client/src/chrome/components/use-menu-button-keyboard.js";
import {
  useOptionalActiveServerStore,
  useOptionalScreenSlots,
  useOptionalSlotValue,
} from "../../../../core/client/src/runtime/screen-context.js";
import { useManagedServer } from "../../../../core/client/src/runtime/managed-server.js";
import type { ConnectionStatus } from "../../../../slots/index.js";
import { useCommodoreListFailed } from "../../../commodore/client/commodore-list.js";
import { useSideBarState } from "../sidebar/objective-records-side-bar-store.js";
import { ScreenMachineCard } from "../sidebar/unified-sidebar-sections.js";
import "./conversation-dock.css";

type ConsoleKind = "local" | "wsl" | "remote";

const SWITCH_PULSE_MS = 720;

function kindLabelKey(kind: ConsoleKind): CoreMessageKey {
  if (kind === "wsl") return "chrome.consoles.wslTag";
  if (kind === "remote") return "chrome.consoles.remote";
  return "chrome.consoles.local";
}

function kindPathKey(kind: ConsoleKind): CoreMessageKey {
  if (kind === "wsl") return "chrome.consoles.path.wsl";
  if (kind === "remote") return "chrome.consoles.path.remote";
  return "chrome.consoles.path.loopback";
}

function ConsoleKindGlyph({ kind }: { readonly kind: ConsoleKind }) {
  if (kind === "wsl") {
    return (
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
        <rect x="1.8" y="2.6" width="12.4" height="10.8" rx="2.2" />
        <path d="m4.8 6.4 2.2 1.8-2.2 1.8M8.4 10h2.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (kind === "remote") {
    return (
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
        <circle cx="8" cy="8" r="5.8" />
        <path d="M2.6 8h10.8M8 2.2c1.8 1.6 2.5 3.6 2.5 5.8S9.8 12.2 8 13.8M8 2.2C6.2 3.8 5.5 5.8 5.5 8s.7 4.2 2.5 5.8" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
      <rect x="2" y="2.6" width="12" height="8.2" rx="1.6" />
      <path d="M5.4 13.4h5.2M8 10.8v2.6" strokeLinecap="round" />
    </svg>
  );
}

/** 현재 기기(로컬 홈) 하단 타일용 플릿 기함기 앰블럼 — favicon.svg 원본 벡터 경로를 그대로 쓴다. */
function FleetDockEmblem() {
  return (
    <svg className="conversation-dock-emblem-svg" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <path className="conversation-dock-emblem-mast" d="M18.25 14.5H48.25L43.25 20L48.25 25.5H26V45.75L18.25 50Z" />
      <path className="conversation-dock-emblem-blade" d="M29 29.5H44.5L40.5 38H29Z" />
    </svg>
  );
}

function ChevronUpGlyph({ className }: { readonly className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M4.5 9.5 8 6l3.5 3.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * 기존 호환 바닥 기여(sidebarFooterEntries · commandBandEntries)를 보존한다.
 * 플러그인 전용 채우기·잘라내기 경로는 상단 이동에 따라 걷고, 남은 호환 기여가 있을 때만 렌더한다.
 */
function SidebarFooterEntries({ popoverAnchorRef }: SidebarFooterEntryContext) {
  const registry = useFeatureRegistry();
  const entries = useMemo<readonly SidebarFooterEntryDescriptor[]>(
    () => [
      ...registry.sidebarFooterEntries,
      ...registry.commandBandEntries.map((entry) => ({
        id: entry.id,
        render: (_context: SidebarFooterEntryContext) => entry.render(),
      })),
    ],
    [registry.sidebarFooterEntries, registry.commandBandEntries],
  );
  if (entries.length === 0) return null;
  return (
    <div className="sidebar-footer-entries">
      {entries.map((entry) => {
        const Render = entry.render;
        return (
          <FeatureErrorBoundary key={entry.id} fallback={null}>
            <Render popoverAnchorRef={popoverAnchorRef} />
          </FeatureErrorBoundary>
        );
      })}
    </div>
  );
}

function dotConnectionFor(
  connection: ConsoleState["connection"],
  connStatus: ConnectionStatus | null,
  lifecycle: ReturnType<typeof useManagedServer>["lifecycle"],
): ConsoleState["connection"] {
  if (
    connection === "offline"
    || connStatus === "closed"
    || connStatus === "unauthorized"
    || connStatus === "incompatible"
    || lifecycle === "stopped"
    || lifecycle === "failed"
  ) {
    return "offline";
  }
  if (
    connection === "connecting"
    || connStatus === "connecting"
    || connStatus === "reconnecting"
    || lifecycle === "starting"
    || lifecycle === "stopping"
  ) {
    return "connecting";
  }
  return "live";
}

/**
 * 사령관 목록을 읽지 못했을 때만 하단 선택기 바로 위에 서는 현재 머신 바. 목록 스크롤 밖에 고정되어 행 칩 대신
 * WSL·원격 머신 관리를 열고 집 콘솔은 상태만 알린다. 목록이 다시 읽히면 사라진다.
 */
function RosterFailureBar({ name, kind, onOpen }: {
  readonly name: string;
  readonly kind: ConsoleKind;
  readonly onOpen: (opener: HTMLButtonElement) => void;
}) {
  const t = useT();
  const kindLabel = t(kindLabelKey(kind));
  const failureText = t(kind === "local" ? "chrome.consoles.rosterFailedHome" : "chrome.consoles.rosterFailedBar");
  const info = (
    <>
      <span className="conversation-dock-failure-icon" aria-hidden="true">
        <ConsoleKindGlyph kind={kind} />
        <span className="conversation-dock-failure-dot" />
      </span>
      <span className="conversation-dock-failure-body">
        <span className="conversation-dock-failure-title">
          <span className="conversation-dock-failure-name">{name}</span>
          <span className="conversation-dock-failure-kind">{kindLabel}</span>
        </span>
        <span className="conversation-dock-failure-sub">{failureText}</span>
      </span>
    </>
  );
  const label = t("chrome.consoles.rosterFailedBarAria", { machine: name });
  return (
    <div className="conversation-dock-failure">
      {kind === "local" ? (
        <div className="conversation-dock-failure-bar" data-console-kind={kind}>{info}</div>
      ) : (
        <button type="button" className="conversation-dock-failure-bar" data-console-kind={kind}
          aria-label={label} title={label} aria-haspopup="dialog" onClick={(event) => onOpen(event.currentTarget)}>
          {info}
          <ChevronGlyph direction="right" className="conversation-dock-failure-next" />
        </button>
      )}
    </div>
  );
}

/**
 * 사이드바 바닥 일체형 앱 메뉴 — 현재 활성 콘솔(이름·종류·경로)을 평면 행으로 보여 주고,
 * 펼친 메뉴에는 도움말·설정만 둔다. 머신 관리는 사령관 행의 머신 칩이, 목록을 읽지 못했을 때는
 * 이 선택기 바로 위의 머신 바가 맡는다. 콘솔 전환은 다른 머신 사령관 행이, 추가는 상단 +가 맡는다.
 */
export function ConversationSideBarBottom({ connection }: { readonly connection: ConsoleState["connection"] }) {
  const t = useT();
  const state = useConsoleState();
  const compact = useSideBarState().compact;
  const slots = useOptionalScreenSlots();
  const activeServerStore = useOptionalActiveServerStore();
  const activeLabel = useOptionalSlotValue(activeServerStore?.connection.label ?? null, null);
  const activeDetail = useOptionalSlotValue(activeServerStore?.connection.detail ?? null, null);
  const activeConnStatus = useOptionalSlotValue(activeServerStore?.connection.status ?? null, null);
  const activeManaged = useManagedServer(activeServerStore);
  const commodoresFailed = useCommodoreListFailed();
  const shellManaged = slots?.shell.managed ?? null;
  const homeStoreId = slots?.connections.home?.id ?? null;

  const [open, setOpen] = useState(false);
  const [pulsing, setPulsing] = useState(false);
  const [machineCard, setMachineCard] = useState<{ id: string; anchor: DOMRect; opener: HTMLButtonElement } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverAnchorRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const prevActiveIdRef = useRef<string | null>(activeServerStore?.id ?? null);
  useViewportFit(menuRef, open);

  const activeId = activeServerStore?.id ?? null;
  const activeIsHome = activeServerStore === null
    ? true
    : (homeStoreId !== null ? activeServerStore.id === homeStoreId : activeServerStore.kind === "home");
  const activeKind: ConsoleKind = activeIsHome ? "local" : activeManaged.isManaged ? "wsl" : "remote";
  const activeName = activeLabel?.trim() || state.consoleName.trim() || t("chrome.consoles.thisComputer");
  const activeKindLabel = t(kindLabelKey(activeKind));
  const activePath = activeDetail?.trim() || t(kindPathKey(activeKind));
  const isLocalHome = activeKind === "local";
  const activeSub = isLocalHome
    ? (activeDetail?.trim() || t("chrome.consoles.currentDevice"))
    : `${activeKindLabel} · ${activePath}`;

  // 활성 콘솔이 바뀌면(사령관 심리스 클릭 등) 메뉴를 닫고 하단 행에 짧은 중립 펄스를 준다.
  useEffect(() => {
    const prev = prevActiveIdRef.current;
    prevActiveIdRef.current = activeId;
    if (prev === null || activeId === null || prev === activeId) return;
    setOpen(false);
    setMachineCard(null);
    setPulsing(true);
    const timer = window.setTimeout(() => setPulsing(false), SWITCH_PULSE_MS);
    return () => window.clearTimeout(timer);
  }, [activeId]);

  // 목록이 다시 읽혀 바가 사라지면 그 바에서 연 카드도 함께 닫는다.
  useEffect(() => {
    if (!commodoresFailed) setMachineCard(null);
  }, [commodoresFailed]);

  const label = t("chrome.system.menu");
  const triggerTitle = isLocalHome
    ? t("chrome.consoles.menu.triggerTitleLocal", { name: activeName, device: activeSub })
    : t("chrome.consoles.menu.triggerTitleSingle", { name: activeName, kind: activeKindLabel, path: activePath });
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

  const dotConnection = dotConnectionFor(connection, activeConnStatus, activeManaged.lifecycle);
  // 로컬·WSL이 정상 연결된 동안에는 상태 점을 두지 않는다. 원격 연결 시 초록 점, 끊김·재연결·중지는 모든 콘솔에서 상태 점으로 알린다.
  const showStatus = dotConnection !== "live" || activeKind === "remote";
  const sideSubmenus = useSideSubmenuGroup();

  // 머신 바는 행 칩과 같은 관리 팝업을 연다 — 이 런타임이 관리하는 WSL은 런타임의 상세 대화상자, 그 밖은 머신 카드.
  // 대화상자는 닫힐 때 직전 초점으로 돌아가므로 먼저 바에 초점을 둔다.
  const openActiveMachine = (opener: HTMLButtonElement) => {
    if (!activeServerStore || activeIsHome) return;
    setOpen(false);
    if (activeManaged.isManaged && shellManaged?.openDetails) {
      opener.focus({ preventScroll: true });
      shellManaged.openDetails(activeServerStore.id);
      return;
    }
    setMachineCard({ id: activeServerStore.id, anchor: opener.getBoundingClientRect(), opener });
  };

  return (
    <div className={`conversation-dock${compact ? " is-compact" : ""}`} role="group" aria-label={t("conversation.side.systemAria")}>
      {commodoresFailed && activeServerStore ? (
        <RosterFailureBar name={activeName} kind={activeKind} onOpen={openActiveMachine} />
      ) : null}
      <div className="conversation-dock-host" ref={rootRef}>
        {/* 앱 메뉴 문은 Desktop 진입 화면의 착지점(선택 계약)이기도 하다 — 엠블럼·워드마크를 걷은 뒤에도 진입 전환이 닻을 찾느라
            상한(2초)까지 기다리지 않게 이 문이 표식 닻을 진다. 워드마크 닻은 없다(표식만 있는 착지). */}
        <button
          ref={triggerRef}
          type="button"
          className={`conversation-dock-avatar conversation-dock-trigger${pulsing ? " is-pulsing" : ""}`}
          aria-label={triggerTitle}
          title={triggerTitle}
          data-console-kind={activeKind}
          data-active-server-id={activeId ?? undefined}
          {...{ [DESKTOP_BRAND_MARK_ATTRIBUTE]: "" }}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls="conversation-host-menu"
          onClick={() => setOpen((value) => !value)}
        >
          <span className={`conversation-dock-icon${isLocalHome ? " is-emblem" : ""}`} aria-hidden="true">
            {isLocalHome ? <FleetDockEmblem /> : <ConsoleKindGlyph kind={activeKind} />}
            {showStatus ? <span className="conversation-dock-status" data-connection={dotConnection} aria-hidden="true" /> : null}
          </span>
          <span className="conversation-dock-body">
            <span className="conversation-dock-row1">
              <span className="conversation-dock-name">{activeName}</span>
            </span>
            <span className="conversation-dock-sub">{activeSub}</span>
          </span>
          <ChevronUpGlyph className="conversation-dock-chevron" />
        </button>

        {/* 설정의 aria-labelledby 닻은 닫혀 있을 때도 남긴다. 닫힌 닻은 열린 오버레이가 아니므로 메뉴 역할은 열렸을 때만 단다.
            다시 열면 자식 메뉴는 닫힌 상태로 시작한다. 첫 단계는 도움말·설정 두 항목뿐이다. */}
        <div key={String(open)} ref={menuRef} id="conversation-host-menu" className="conversation-dock-menu" role={open ? "menu" : undefined} aria-label={label} hidden={!open}>
          <ConsoleHelpMenu menuItem sideSubmenuGroup={sideSubmenus} />
          <div className="conversation-dock-settings" onClick={() => setOpen(false)}><SettingsButton menuItem /></div>
        </div>

        {/* 새 버전 말풍선은 메뉴 밖에서 이 버튼을 가리킨다. 메뉴 안에 두면 닫힌 메뉴와 함께 숨는다. */}
        <ConsoleUpdateNotice suppressed={open} onEscape={() => triggerRef.current?.focus({ preventScroll: true })} />
      </div>
      <span className="conversation-dock-popover-anchor" ref={popoverAnchorRef} aria-hidden="true" />
      <SidebarFooterEntries popoverAnchorRef={popoverAnchorRef} />
      {machineCard && activeServerStore?.id === machineCard.id ? (
        <ScreenMachineCard
          anchor={machineCard.anchor} opener={machineCard.opener} store={activeServerStore}
          isActive isHome={activeIsHome} onClose={() => setMachineCard(null)}
        />
      ) : null}
    </div>
  );
}
