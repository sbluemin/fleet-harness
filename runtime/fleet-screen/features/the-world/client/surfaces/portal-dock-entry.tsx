import type { ConsoleLocale } from "@fleet-console/i18n";
import { PopupPortal } from "@fleet-console/ui/popup-layer";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import type { WorldLifecycleState } from "../../shared/world-types.js";
import type { TheWorldCoreDeps } from "../deps.js";
import { getPortalT } from "../portal-i18n.js";
import {
  enterTheWorld,
  getWorldStoreSnapshot,
  isWorldForegroundLifecycle,
  isWorldLoadedLifecycle,
  subscribeWorldStore,
  suspendTheWorld,
  unloadTheWorld,
} from "../world-store.js";

export type WorldGlyphState = "closed" | "suspended" | "open";

/**
 * 사이드바 「목표」 글리프(`CommandBoardGlyph`, 16×16 · strokeWidth 1.4)와 톤·선 굵기를 맞춘 20면체(D20) 로우폴리 글리프.
 * 플릿 브라우저 지구본(`CaptionBrowserUseGlyph`)과 외곽 실루엣을 갈라 사이드바·⌘K 팔레트에서 함께 쓴다.
 * - `closed`: 일반 사이드바 아이콘과 동일한 단색 와이어프레임
 * - `suspended`: 은은한 액센트 틴트와 미세 코어 점등(백그라운드 상주 신호)
 * - `open`: 선명한 액센트 스트로크·내부 면 소프트 채움·코어 점등(현재 열림 신호)
 */
export function TheWorldGlyph({
  size,
  strokeWidth = 1.4,
  state = "closed",
}: {
  readonly size?: number;
  readonly strokeWidth?: number;
  readonly state?: WorldGlyphState;
}) {
  const innerStroke = Number(((strokeWidth * 1.1) / 1.4).toFixed(2));
  return (
    <svg
      className="the-world-glyph"
      data-glyph-state={state}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path className="the-world-glyph-shell" d="M8 1.9 13.3 4.95v6.1L8 14.1 2.7 11.05v-6.1Z" />
      <path className="the-world-glyph-facet" d="M8 4.8 11.1 10.1H4.9Z" strokeWidth={innerStroke} />
      <path className="the-world-glyph-rib" d="M8 1.9v2.9" strokeWidth={innerStroke} />
      <path className="the-world-glyph-rib" d="M2.7 4.95 4.9 10.1 8 14.1" strokeWidth={innerStroke} />
      <path className="the-world-glyph-rib" d="M13.3 4.95 11.1 10.1 8 14.1" strokeWidth={innerStroke} />
      {state !== "closed" ? (
        <circle
          className="the-world-glyph-core"
          cx="8"
          cy="8.35"
          r={state === "open" ? 1.35 : 1.15}
          stroke="none"
        />
      ) : null}
    </svg>
  );
}

/** 더 월드 명시적 종료(「월드 재우기」) 초승달 글리프. */
function CrescentMoonGlyph({ size = 13 }: { readonly size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.45}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M13.2 9.6A5.6 5.6 0 0 1 6.4 2.8a5.8 5.8 0 1 0 6.8 6.8Z" />
    </svg>
  );
}

function DesktopCompanionGlyph() {
  return (
    <svg
      width={12}
      height={12}
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="1.6" y="2.3" width="10.8" height="7.4" rx="1.6" />
      <path d="M5 12h4M7 9.7V12" />
    </svg>
  );
}

function readWorldLifecycle(): WorldLifecycleState {
  return getWorldStoreSnapshot().lifecycle;
}

/**
 * 더 월드가 닫혀 있는 일반 콘솔 상태에서도 전체 3D 월드 프로젝션(`useWorldSnapshot`)을 돌리지 않고,
 * 사령관 Ask·결정 대기·구성원 응답 대기 여부만 O(N) 불리언으로 경량 계산한다.
 */
function useHasWorldAttention(deps: TheWorldCoreDeps): boolean {
  const subscribeAttention = useCallback(
    (listener: () => void) => {
      const unsubCommodores = deps.subscribeCommodores(listener);
      const unsubClusters = deps.clusters.subscribe(listener);
      const unsubCommodoreHost = deps.commodore.subscribe(listener);
      return () => {
        unsubCommodores();
        unsubClusters();
        unsubCommodoreHost();
      };
    },
    [deps],
  );
  const readAttention = useCallback((): boolean => {
    const commodores = deps.readCommodores();
    for (const row of commodores) {
      if (deps.commodore.read(row.commodoreId).asks.length > 0) return true;
    }
    const clusters = deps.clusters.get();
    for (const cluster of clusters) {
      if (cluster.row?.personTurnAt !== undefined || cluster.row?.glyph === "review") return true;
      for (const member of cluster.members) {
        if (member.pending) continue;
        if (member.awaitingInput === true || member.progress === "awaiting") return true;
      }
    }
    return false;
  }, [deps]);
  return useSyncExternalStore(subscribeAttention, readAttention, readAttention);
}

function resolveInitialActorId(deps: TheWorldCoreDeps): string | null {
  const activeObj = deps.getActiveObjectiveId();
  if (activeObj) {
    for (const cluster of deps.clusters.get()) {
      if (cluster.root === activeObj) return `commander:${cluster.root}`;
      for (const member of cluster.members) {
        if (!member.pending && member.objectiveId === activeObj) return `member:${member.objectiveId}`;
      }
    }
  }
  const viewedCmdr = deps.getViewedCommodoreId();
  if (viewedCmdr) return `commodore:${viewedCmdr}`;
  const firstCommodore = deps.readCommodores()[0];
  return firstCommodore ? `commodore:${firstCommodore.commodoreId}` : null;
}

/**
 * 데스크톱 왼쪽 사이드바 상단(「목표」 행 바로 아래)에 장착되는 「더 월드」 진입 버튼.
 * 실험 기능(`experiments.theWorld`)이 꺼져 있으면 아무것도 그리지 않고 스냅샷 구독도 생략한다.
 */
export function PortalDockEntry({
  deps,
  compact = false,
  locale,
}: {
  readonly deps: TheWorldCoreDeps;
  readonly compact?: boolean | undefined;
  readonly locale?: ConsoleLocale | undefined;
}) {
  const enabled = useSyncExternalStore(deps.subscribeEnabled, deps.isEnabled, deps.isEnabled);
  if (!enabled) return null;
  return <PortalDockEntryContent deps={deps} compact={compact} locale={locale} />;
}

function PortalDockEntryContent({
  deps,
  compact = false,
  locale,
}: {
  readonly deps: TheWorldCoreDeps;
  readonly compact?: boolean | undefined;
  readonly locale?: ConsoleLocale | undefined;
}) {
  const hasAttention = useHasWorldAttention(deps);
  const lifecycle = useSyncExternalStore(subscribeWorldStore, readWorldLifecycle, readWorldLifecycle);
  const worldLoaded = isWorldLoadedLifecycle(lifecycle);
  const worldForeground = isWorldForegroundLifecycle(lifecycle);
  const worldSuspended = lifecycle === "suspended";
  const worldStateAttr = worldForeground ? "open" : worldSuspended ? "suspended" : "closed";
  const companionPort = deps.desktopCompanion ?? null;
  const subscribeCompanion = useCallback(
    (listener: () => void) => (companionPort ? companionPort.subscribeEnabled(listener) : () => undefined),
    [companionPort],
  );
  const readCompanionEnabled = useCallback(
    () => (companionPort ? companionPort.isEnabled() : false),
    [companionPort],
  );
  const companionEnabled = useSyncExternalStore(subscribeCompanion, readCompanionEnabled, readCompanionEnabled);
  const subscribeEntryGuide = useCallback(
    (listener: () => void) =>
      companionPort?.subscribeEntryGuidePending
        ? companionPort.subscribeEntryGuidePending(listener)
        : () => undefined,
    [companionPort],
  );
  const readEntryGuidePending = useCallback(
    () => (companionPort?.isEntryGuidePending ? companionPort.isEntryGuidePending() : false),
    [companionPort],
  );
  const entryGuidePending = useSyncExternalStore(
    subscribeEntryGuide,
    readEntryGuidePending,
    readEntryGuidePending,
  );
  const portalLineRef = useRef<HTMLDivElement>(null);
  const compactRestTriggerRef = useRef<HTMLButtonElement>(null);
  const [compactRestTip, setCompactRestTip] = useState<DOMRect | null>(null);
  const companionGuideEligible = !compact && companionEnabled && companionPort !== null && entryGuidePending && !worldForeground;
  const [blockingModalOpen, setBlockingModalOpen] = useState<boolean>(() =>
    typeof document !== "undefined" && document.documentElement.hasAttribute("data-modal-open"),
  );
  useEffect(() => {
    if (!companionGuideEligible || typeof document === "undefined") {
      setBlockingModalOpen(false);
      return undefined;
    }
    const root = document.documentElement;
    const sync = () => {
      setBlockingModalOpen(root.hasAttribute("data-modal-open"));
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["data-modal-open"] });
    return () => observer.disconnect();
  }, [companionGuideEligible]);
  const modalOpenNow = typeof document !== "undefined" && document.documentElement.hasAttribute("data-modal-open");
  const showEntryGuide = companionGuideEligible && !blockingModalOpen && !modalOpenNow;
  const [guideAnchor, setGuideAnchor] = useState<{
    readonly left: number;
    readonly top: number;
    readonly arrowTop: number;
  } | null>(null);

  useLayoutEffect(() => {
    if (!showEntryGuide) {
      setGuideAnchor(null);
      return undefined;
    }
    const update = () => {
      const el = portalLineRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
      const vh = typeof window !== "undefined" ? window.innerHeight : 800;
      const cardWidth = 256;
      const cardEstimatedHeight = 128;
      const left = Math.max(8, Math.min(rect.right + 10, vw - cardWidth - 8));
      const top = Math.max(8, Math.min(rect.top - 6, vh - cardEstimatedHeight - 8));
      const rowCenterY = rect.top + rect.height / 2;
      const arrowTop = Math.max(12, Math.min(40, rowCenterY - top));
      setGuideAnchor({ left, top, arrowTop });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    const ro = typeof ResizeObserver !== "undefined" && portalLineRef.current
      ? new ResizeObserver(update)
      : null;
    if (ro && portalLineRef.current) ro.observe(portalLineRef.current);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      ro?.disconnect();
    };
  }, [showEntryGuide]);

  const handleDismissGuide = useCallback(() => {
    companionPort?.dismissEntryGuide?.();
  }, [companionPort]);

  const handleEnterCompanion = useCallback(() => {
    companionPort?.dismissEntryGuide?.();
    unloadTheWorld();
    companionPort?.enter();
  }, [companionPort]);

  useEffect(() => {
    if (!showEntryGuide || typeof document === "undefined") return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (document.documentElement.hasAttribute("data-modal-open")) return;
      event.preventDefault();
      handleDismissGuide();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [showEntryGuide, handleDismissGuide]);

  const t = getPortalT(locale ?? deps.commodore.language());

  const handleToggle = () => {
    if (worldForeground) {
      suspendTheWorld();
      return;
    }
    deps.closeCommandBoard?.();
    enterTheWorld({
      reducedMotion: deps.isReducedMotion(),
      initialActorId: worldSuspended ? null : resolveInitialActorId(deps),
    });
  };

  const handleRestWorld = () => {
    setCompactRestTip(null);
    unloadTheWorld();
  };

  const portalTitle = worldForeground
    ? t("portal.exitTitle")
    : worldSuspended
      ? t("portal.resumeTitle")
      : t("portal.title");
  const portalAria = worldForeground
    ? t("portal.exitAria")
    : worldSuspended
      ? t("portal.resumeAria")
      : t("portal.aria");

  if (compact) {
    const showCompactRestTip = () => {
      setCompactRestTip(compactRestTriggerRef.current?.getBoundingClientRect() ?? null);
    };
    return (
      <div className="the-world-portal-compact-wrap" data-world-state={worldStateAttr}>
        <button
          type="button"
          className={`the-world-portal-compact${worldForeground ? " is-active" : ""}${worldSuspended ? " is-loaded is-suspended" : ""}`}
          data-world-state={worldStateAttr}
          aria-pressed={worldForeground}
          title={portalTitle}
          aria-label={portalAria}
          onClick={handleToggle}
        >
          <TheWorldGlyph size={16} state={worldStateAttr} />
          {hasAttention ? <span className="the-world-portal-dot" aria-hidden="true" /> : null}
        </button>
        {worldLoaded ? (
          <>
            <button
              ref={compactRestTriggerRef}
              type="button"
              className="the-world-rest-compact"
              data-world-rest-btn=""
              title={t("portal.restTitle")}
              aria-label={t("portal.restAria")}
              onClick={handleRestWorld}
              onPointerEnter={showCompactRestTip}
              onPointerLeave={() => setCompactRestTip(null)}
              onFocus={showCompactRestTip}
              onBlur={() => setCompactRestTip(null)}
            >
              <CrescentMoonGlyph size={12} />
            </button>
            <PopupPortal open={Boolean(compactRestTip)} mode="passive">
              {compactRestTip ? (
                <span
                  className="the-world-rest-compact-tip"
                  role="tooltip"
                  style={{ left: compactRestTip.right + 10, top: compactRestTip.top + compactRestTip.height / 2 }}
                >
                  {t("portal.restLabel")}
                </span>
              ) : null}
            </PopupPortal>
          </>
        ) : null}
      </div>
    );
  }

  const showCompanion = companionEnabled && companionPort !== null;
  const portalButton = (
    <button
      type="button"
      className={`the-world-portal-btn${worldForeground ? " is-active" : ""}${worldSuspended ? " is-loaded is-suspended" : ""}`}
      data-world-state={worldStateAttr}
      aria-pressed={worldForeground}
      title={portalTitle}
      aria-label={portalAria}
      onClick={handleToggle}
    >
      <span className="the-world-portal-icon" aria-hidden="true">
        <TheWorldGlyph size={14} state={worldStateAttr} />
      </span>
      <span className="the-world-portal-label">{t("portal.label")}</span>
      {hasAttention ? <span className="the-world-portal-attention" aria-hidden="true" /> : null}
    </button>
  );

  if (!showCompanion && !worldLoaded) {
    return portalButton;
  }

  return (
    <div
      ref={portalLineRef}
      className={`the-world-portal-line${showCompanion ? " has-companion-chip" : ""}${worldLoaded ? " has-rest-action" : ""}${showEntryGuide ? " is-companion-guide-open" : ""}`}
      data-world-state={worldStateAttr}
    >
      {portalButton}
      <div className="the-world-portal-actions">
        {showCompanion ? (
          <button
            type="button"
            className="the-world-companion-chip"
            data-companion-entry-chip=""
            title={t("portal.companionTitle")}
            aria-label={t("portal.companionAria")}
            onClick={handleEnterCompanion}
          >
            <DesktopCompanionGlyph />
            <span className="the-world-companion-chip-label">{t("portal.companionLabel")}</span>
          </button>
        ) : null}
        {worldLoaded ? (
          <button
            type="button"
            className="the-world-rest-btn"
            data-world-rest-btn=""
            title={t("portal.restTitle")}
            aria-label={t("portal.restAria")}
            onClick={handleRestWorld}
          >
            <span className="the-world-rest-icon" aria-hidden="true">
              <CrescentMoonGlyph size={13} />
            </span>
            <span className="the-world-rest-label-wrap">
              <span className="the-world-rest-label">{t("portal.restLabel")}</span>
            </span>
          </button>
        ) : null}
      </div>
      {showEntryGuide && guideAnchor ? (
        <PopupPortal open mode="passive" interactive onPassiveEscape={handleDismissGuide}>
          <aside
            className="the-world-companion-guide"
            data-companion-entry-guide=""
            role="region"
            aria-label={t("portal.companionGuideTitle")}
            style={{ left: guideAnchor.left, top: guideAnchor.top }}
          >
            <span
              className="the-world-companion-guide-arrow"
              aria-hidden="true"
              style={{ top: guideAnchor.arrowTop }}
            />
            <div className="the-world-companion-guide-head">
              <span className="the-world-companion-guide-title">
                <DesktopCompanionGlyph />
                <span>{t("portal.companionGuideTitle")}</span>
              </span>
              <button
                type="button"
                className="the-world-companion-guide-close"
                data-companion-guide-close=""
                aria-label={t("portal.companionGuideCloseAria")}
                onClick={handleDismissGuide}
              >
                ×
              </button>
            </div>
            <p className="the-world-companion-guide-body">{t("portal.companionGuideBody")}</p>
            <div className="the-world-companion-guide-actions">
              <button
                type="button"
                className="the-world-companion-guide-btn is-primary"
                data-companion-guide-enter=""
                onClick={handleEnterCompanion}
              >
                {t("portal.companionGuideEnter")}
              </button>
              <button
                type="button"
                className="the-world-companion-guide-btn"
                data-companion-guide-dismiss=""
                onClick={handleDismissGuide}
              >
                {t("portal.companionGuideDismiss")}
              </button>
            </div>
          </aside>
        </PopupPortal>
      ) : null}
    </div>
  );
}
