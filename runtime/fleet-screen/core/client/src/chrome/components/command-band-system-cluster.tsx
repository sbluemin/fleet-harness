import { PopupPortal, usePopupDismiss, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import { ChevronGlyph } from "@fleet-console/ui/react";
import { useEffect, useRef, useState } from "react";

import { useConsoleUpdateAction } from "./console-update-action.js";
import { fetchPublicGithubStars, isGithubStarCacheFresh, readCachedGithubStars, writeCachedGithubStars } from "../../runtime/public-read.js";
import { useFleetMachines } from "../../runtime/fleet.js";
import { useOptionalScreenSlots } from "../../runtime/screen-context.js";
import type { ServerStore } from "../../runtime/server-store.js";
import { requestDesktopShellUpdate, type DesktopShellUpdate } from "../../integration/desktop-shell-update.js";
import { useFleetUpdates, useUpdateSignals } from "./update-notice-bubble.js";
import { useT } from "../../i18n/index.js";
import { FEATURE_CARDS } from "../../../../../features/onboarding/client/feature-cards.js";
import { openFeatureCardsReplay, openFleetAtAGlance, openWhatsNew } from "../../integration/store.js";
import { KeyboardShortcutsDialog } from "./keyboard-shortcuts-dialog.js";
import { useMenuButtonKeyboard } from "./use-menu-button-keyboard.js";
import { useSideSubmenu, type SideSubmenuGroup } from "./use-side-submenu.js";

export { placeSubmenu, submenuContentHeight, useSideSubmenuGroup, type SideSubmenuGroup, type SubmenuPlacement } from "./use-side-submenu.js";

interface GithubStarsState {
  readonly count: number | null;
  readonly status: "idle" | "loading" | "ready" | "error";
}

const GITHUB_REPO_URL = "https://github.com/sbluemin/fleet-harness";
const GITHUB_STARGAZERS_URL = "https://github.com/sbluemin/fleet-harness/stargazers";
const GITHUB_LATEST_RELEASE_URL = "https://github.com/sbluemin/fleet-harness/releases/latest";

/** 도움말 메뉴 — 도구모음의 한 칸이다. 상단 바에서는 아래로, 독의 메뉴 항목에서는 호스트와 같이 옆으로 열린다. */
export function ConsoleHelpMenu({ menuItem = false, sideSubmenuGroup }: { readonly menuItem?: boolean; readonly sideSubmenuGroup?: SideSubmenuGroup } = {}) {
  const updates = useFleetUpdates();
  return (
    <HelpMenu
      menuItem={menuItem}
      sideSubmenuGroup={sideSubmenuGroup}
      updateAvailable={updates.some((entry) => entry.state.updateAvailable)}
    />
  );
}

function HelpMenu({ updateAvailable, menuItem, sideSubmenuGroup }: {
  readonly menuItem?: boolean;
  readonly sideSubmenuGroup?: SideSubmenuGroup;
  readonly updateAvailable: boolean;
}) {
  const t = useT();
  const machines = useFleetMachines();
  const rootRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const submenuLayerId = usePopupLayerId();
  const [open, setOpen] = useState(false);
  const side = useSideSubmenu({
    enabled: menuItem === true,
    open,
    setOpen,
    rootRef,
    triggerRef,
    panelRef: menuRef,
    group: menuItem === true ? sideSubmenuGroup : undefined,
  });
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  // 메뉴가 열릴 때마다 셸 스냅샷을 다시 읽는다 — 느린 핸드오프에서는 버전이 첫 읽기 뒤에 도착한다.
  const [opens, setOpens] = useState(0);
  useEffect(() => { if (open) setOpens((count) => count + 1); }, [open]);
  const { shell, shellUpdate, updateReady } = useUpdateSignals(opens, updateAvailable);

  // 메뉴 항목일 때는 옆 서브메뉴가 키·바깥 누름을 맡는다. 도구모음 칩은 아래로 열리는 판 그대로다.
  // 위치·모양·여는 방식은 바꾸지 않고 팝업 층에만 등록해 LIFO Esc와 정지 덮개의 `dismissAllLayers`를 따른다.
  useMenuButtonKeyboard(rootRef, triggerRef, menuRef, menuItem === true ? false : open, setOpen, false, false);
  usePopupDismiss({
    open,
    layerId: menuItem === true ? submenuLayerId : undefined,
    surfaceRef: menuRef,
    anchorRefs: [triggerRef],
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    onDismiss: (reason) => {
      const inPanel = menuRef.current?.contains(document.activeElement) === true;
      side.clearHoverTimers();
      setOpen(false);
      if (reason === "escape" && (menuItem !== true || inPanel)) {
        triggerRef.current?.focus();
      }
    },
  });

  const inWorldSidebar = open && menuItem === true && rootRef.current?.closest('.objective-records-side-bar[data-screen-context="world"]') !== null;
  const menuPanel = open ? (
    <div
      ref={menuRef}
      className="command-band-system-menu" role="menu"
      aria-label={t("chrome.system.help")}
      data-screen-context={inWorldSidebar ? "world" : undefined}
      onPointerEnter={side.onPanelPointerEnter}
      onPointerLeave={side.onPanelPointerLeave}
    >
      <button type="button" role="menuitem" onClick={() => { setOpen(false); openWhatsNew(); }}><WhatsNewGlyph /><span>{t("chrome.system.whatsNew")}</span></button>
      <button type="button" role="menuitem" onClick={() => { setOpen(false); setShortcutsOpen(true); }}><KeyboardGlyph /><span>{t("chrome.system.keyboardShortcuts")}</span></button>
      <button type="button" role="menuitem" onClick={() => { setOpen(false); openFleetAtAGlance(); }}><FleetGlanceGlyph /><span>{t("chrome.system.fleetAtAGlance")}</span></button>
      {FEATURE_CARDS.length > 0 ? <button type="button" role="menuitem" onClick={() => { setOpen(false); openFeatureCardsReplay(); }}><FeatureCardsGlyph /><span>{t("chrome.system.featureCardsReplay")}</span></button> : null}
      <div className="command-band-system-menu-divider" role="separator" />
      {machines.map((machine) => <ConsoleVersionRow key={machine.id} store={machine} />)}
      {shell.desktopVersion ? <DesktopVersionRow version={shell.desktopVersion} update={shellUpdate} /> : null}
      <div className="command-band-system-menu-divider" role="separator" />
      <GithubLinks />
    </div>
  ) : null;

  return <span ref={rootRef} className="command-band-system-anchor">
    {/* 표식은 실행 버튼 위에 있어야 한다. 설정에 붙어 있던 동안 그 점을 따라간 사람은
        업데이트가 없는 화면에 도착했다. 색·크기·위치는 그대로 옮겨 온 것이며, 커맨드 밴드에
        같은 뜻의 표식이 둘이 되지 않도록 설정 쪽은 함께 제거했다. */}
    <button ref={triggerRef} type="button" role={menuItem ? "menuitem" : undefined} className="command-band-button command-band-help" onClick={() => { if (!side.openByHand()) setOpen((previous) => !previous); }} onPointerEnter={side.onTriggerPointerEnter} onPointerLeave={side.onTriggerPointerLeave} onKeyDown={side.onTriggerKeyDown} aria-haspopup="menu" aria-expanded={open} aria-label={updateReady ? t("chrome.system.helpUpdateReady") : t("chrome.system.help")} data-tip={updateReady ? t("chrome.system.helpUpdateReady") : t("chrome.system.help")}>
      <HelpGlyph />
      {menuItem ? <><span className="conversation-dock-label">{t("chrome.system.help")}</span><ChevronGlyph direction="right" className="conversation-dock-next" /></> : null}
      {updateReady ? <span className="command-band-update-dot" aria-hidden="true" /> : null}
    </button>
    {menuItem === true
      ? <PopupPortal open={open} layerId={submenuLayerId} mode="modal">{menuPanel}</PopupPortal>
      : menuPanel}
    {shortcutsOpen ? <KeyboardShortcutsDialog onClose={() => { setShortcutsOpen(false); triggerRef.current?.focus(); }} /> : null}
  </span>;
}

function ConsoleVersionRow({ store }: { store: ServerStore }) {
  const action = useConsoleUpdateAction(store);
  const inlineVersion = !action.detail && !action.machine ? action.versions : "";
  const detailLine = [action.machine, inlineVersion ? "" : action.versions, action.detail].filter(Boolean).join(" · ");
  return <>
    <button type="button" role="menuitem" className={`command-band-version-row command-band-version-row--${action.armed ? "warn" : "info"}`}
      onClick={action.apply} disabled={action.disabled} aria-busy={action.busy}>
      <TerminalGlyph /><span className="command-band-version-row-name">Console</span>
      {inlineVersion ? <span className="command-band-version-row-version">{inlineVersion}</span> : null}
      <span className="command-band-version-row-chip">{action.label}</span>
    </button>
    {detailLine ? <div className="console-version-detail" role="status">{detailLine}</div> : null}
  </>;
}

/**
 * 이 창을 든 Fleet Desktop. 행은 두 몫으로 나뉜다 — 이름·버전 쪽은 무엇이 바뀌는지 보러 릴리스 페이지로
 * 나가고, 오른쪽 칩은 이 자리에서 갱신을 수행한다. 하나로 합치면 "무엇이 바뀌었나"를 보려던 손이
 * 설치를 시작하게 된다.
 */
function DesktopVersionRow({ version, update }: {
  readonly version: string;
  readonly update: DesktopShellUpdate;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const body = <><MonitorGlyph /><span className="command-band-version-row-name">Desktop</span><span className="command-band-version-row-version">v{version}</span></>;
  const releases = (
    <a
      className="command-band-version-row-main"
      href={GITHUB_LATEST_RELEASE_URL}
      target="_blank"
      rel="noopener noreferrer"
      role="menuitem"
      aria-label={t("chrome.system.version.desktop", { version })}
      title={t("chrome.system.version.desktopReleasesTitle")}
    >
      {body}
    </a>
  );

  if (update.stage === "idle") {
    return (
      <div className="command-band-version-row command-band-version-row--split">
        {releases}
        <VersionRefresh />
      </div>
    );
  }

  if (update.stage === "downloading") {
    return (
      <div className="command-band-version-row command-band-version-row--split command-band-version-row--live" aria-live="polite">
        {releases}
        <span className="command-band-version-row-chip" aria-label={t("chrome.system.version.desktopDownloading", { latest: update.version ?? "" })}>
          {t("chrome.system.desktopUpdate.downloading", { percent: update.percent ?? 0 })}
        </span>
      </div>
    );
  }

  // 내려받기는 재시도할 수 있는 실패다 — 칩을 잠그지 않고 같은 자리에서 다시 누르게 둔다.
  const failed = update.stage === "error";
  const ready = update.stage === "ready";
  const command = ready ? "restart" : "download";
  const label = failed
    ? t("common.retry")
    : ready
      ? t("chrome.system.desktopUpdate.restart")
      : t("chrome.system.desktopUpdate.download", { latest: update.version ?? "" });

  return (
    <div className={`command-band-version-row command-band-version-row--split command-band-version-row--${failed ? "error" : "info"}`}>
      {releases}
      <button
        type="button"
        role="menuitem"
        className="command-band-version-row-chip command-band-version-row-chip--action"
        disabled={busy}
        onClick={() => {
          if (busy) return;
          setBusy(true);
          void requestDesktopShellUpdate(command).finally(() => setBusy(false));
        }}
        aria-label={t("chrome.system.version.desktopUpdate", { version, latest: update.version ?? "" })}
        title={ready ? t("chrome.system.desktopUpdate.restartTitle") : t("chrome.system.desktopUpdate.downloadTitle")}
        aria-live="polite"
      >
        {label}
      </button>
    </div>
  );
}

/** 확인 요청의 수락은 최신이라는 뜻이 아니다. 결과는 앱 상태 스트림이 표시한다. */
function VersionRefresh() {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return <button type="button" role="menuitem" className="command-band-version-row-refresh" disabled={busy}
    onClick={async () => { setBusy(true); setFailed(!await requestDesktopShellUpdate("check")); setBusy(false); }}
    aria-label={t(busy ? "chrome.system.version.checking" : "chrome.system.version.check")}>
    {failed ? t("chrome.system.version.checkFailed") : <RefreshGlyph />}
  </button>;
}

function GithubLinks() {
  const t = useT();
  const slots = useOptionalScreenSlots();
  const stars = useGithubStars();
  const hasCount = stars.count !== null;
  const openLink = (url: string) => (event: React.MouseEvent<HTMLAnchorElement>) => {
    const openExternal = slots?.shell.openExternal;
    if (!openExternal) return;
    event.preventDefault();
    openExternal(url);
  };
  return (
    <div className="command-band-github" role="group" aria-label={t("chrome.system.github")}>
      <a className="command-band-github-link" href={GITHUB_REPO_URL} target="_blank" rel="noopener noreferrer" role="menuitem" aria-label={t("chrome.system.openGithub")} title={t("chrome.system.githubRepo")} onClick={openLink(GITHUB_REPO_URL)}>
        <GithubMarkIcon />
      </a>
      <a className="command-band-github-stars" href={GITHUB_STARGAZERS_URL} target="_blank" rel="noopener noreferrer" role="menuitem" aria-label={hasCount ? t("chrome.system.githubStars", { count: stars.count!.toLocaleString() }) : t("chrome.system.starOnGithub")} title={t("chrome.system.starOnGithub")} onClick={openLink(GITHUB_STARGAZERS_URL)}>
        <StarIcon />
        {hasCount ? <span className="command-band-github-stars-count">{formatStarCount(stars.count!)}</span> : null}
      </a>
    </div>
  );
}

function useGithubStars(): GithubStarsState {
  const [state, setState] = useState<GithubStarsState>(() => {
    const cached = readCachedGithubStars();
    return cached === null ? { count: null, status: "idle" } : { count: cached, status: "ready" };
  });

  useEffect(() => {
    if (isGithubStarCacheFresh()) return;
    let cancelled = false;
    setState((previous) => (previous.status === "ready" ? previous : { ...previous, status: "loading" }));
    void fetchPublicGithubStars().then((count) => {
      if (cancelled) return;
      if (count === null) {
        setState((previous) => ({ count: previous.count, status: previous.count === null ? "error" : "ready" }));
        return;
      }
      writeCachedGithubStars(count);
      setState({ count, status: "ready" });
    });
    return () => { cancelled = true; };
  }, []);

  return state;
}

function formatStarCount(count: number): string {
  if (count < 1000) return String(count);
  const thousands = count / 1000;
  return thousands < 10 ? `${thousands.toFixed(1)}k` : `${Math.round(thousands)}k`;
}

function HelpGlyph() {
  return <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="M6.2 6.2a1.8 1.8 0 1 1 2.6 1.7c-.5.3-.8.6-.8 1.1v.4" fill="none" stroke="currentColor" strokeWidth="1.2" /><circle cx="8" cy="11.6" r=".7" fill="currentColor" /></svg>;
}

function WhatsNewGlyph() {
  return <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 5h12v8H2zM2 5l2-2.5h8L14 5M8 5v8" fill="none" stroke="currentColor" strokeWidth="1.2" /></svg>;
}

// 콘솔 — 둥근 창 안의 프롬프트. "콘솔"이라는 이름을 그대로 그림으로 옮긴 보편 기호.
function TerminalGlyph() {
  return <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="1.8" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="M4.5 6l2.2 2-2.2 2M8.2 10h3.3" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

// 데스크톱 — 화면과 받침. 이 기계에 설치된 앱을 기기 실루엣으로 말한다.
function MonitorGlyph() {
  return <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="8.5" rx="1.8" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="M8 11v2.5M5.5 13.5h5" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" /></svg>;
}

// 새로고침 — 열린 원호와 화살촉. 다른 메뉴 글리프와 같은 1.2px 선.
function RefreshGlyph() {
  return <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.8v2.4h-2.4" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function KeyboardGlyph() {
  return <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="4" width="13" height="8" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="M4 7h1m2 0h1m2 0h1M5 9.5h6" fill="none" stroke="currentColor" strokeWidth="1.2" /></svg>;
}

// 한눈에 보기 — 가운데 점(사람)을 궤도와 바깥 점(에이전트)이 도는 모양.
function FleetGlanceGlyph() {
  return <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="1.8" fill="currentColor" /><ellipse cx="8" cy="8" rx="6" ry="3.4" fill="none" stroke="currentColor" strokeWidth="1.2" transform="rotate(-24 8 8)" /><circle cx="12.8" cy="5.2" r="1.1" fill="currentColor" /></svg>;
}

// 새 기능 다시보기 — 겹쳐 쌓인 카드 두 장. 카드를 한 장씩 넘겨 다시 본다는 뜻이다.
function FeatureCardsGlyph() {
  return <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="4.5" width="9.5" height="9" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="M5 2.5h7.4a1.6 1.6 0 0 1 1.6 1.6v6.9" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" /></svg>;
}

function GithubMarkIcon() {
  return <svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.65 7.65 0 0 1 2-.27c.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" /></svg>;
}

function StarIcon() {
  return <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.2 9.41 6.26 13.71 6.35 10.28 8.94 11.53 13.05 8 10.6 4.47 13.05 5.72 8.94 2.29 6.35 6.59 6.26Z" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" /></svg>;
}
