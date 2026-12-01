import type { ConsoleLocale } from "@fleet-console/i18n";
import { useCallback, useSyncExternalStore } from "react";

import type { TheWorldCoreDeps } from "../deps.js";
import { getPortalT } from "../portal-i18n.js";
import { enterTheWorld, exitTheWorld, getWorldStoreSnapshot, subscribeWorldStore } from "../world-store.js";

/** 사이드바 「목표」 글리프(`CommandBoardGlyph`, 16×16 · strokeWidth 1.4)와 톤·선 굵기를 맞춘 단색 지구본 글리프. */
function TheWorldGlyph({ size = 14 }: { readonly size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="5.6" />
      <ellipse cx="8" cy="8" rx="2.6" ry="5.6" />
      <path d="M2.6 8h10.8" />
    </svg>
  );
}

function readWorldOpen(): boolean {
  return getWorldStoreSnapshot().lifecycle !== "closed";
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
  if (!enabled || deps.isMobileLayout()) return null;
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
  const worldOpen = useSyncExternalStore(subscribeWorldStore, readWorldOpen, readWorldOpen);
  const t = getPortalT(locale ?? deps.commodore.language());

  const handleToggle = () => {
    if (worldOpen) {
      exitTheWorld({ reducedMotion: deps.isReducedMotion() });
      return;
    }
    deps.closeCommandBoard?.();
    enterTheWorld({
      reducedMotion: deps.isReducedMotion(),
      initialActorId: resolveInitialActorId(deps),
    });
  };

  const portalTitle = worldOpen ? t("portal.exitTitle") : t("portal.title");
  const portalAria = worldOpen ? t("portal.exitAria") : t("portal.aria");

  if (compact) {
    return (
      <button
        type="button"
        className={`the-world-portal-compact${worldOpen ? " is-active" : ""}`}
        aria-pressed={worldOpen}
        title={portalTitle}
        aria-label={portalAria}
        onClick={handleToggle}
      >
        <TheWorldGlyph size={16} />
        {hasAttention ? <span className="the-world-portal-dot" aria-hidden="true" /> : null}
      </button>
    );
  }

  return (
    <button
      type="button"
      className={`the-world-portal-btn${worldOpen ? " is-active" : ""}`}
      aria-pressed={worldOpen}
      title={portalTitle}
      aria-label={portalAria}
      onClick={handleToggle}
    >
      <span className="the-world-portal-icon" aria-hidden="true">
        <TheWorldGlyph size={14} />
      </span>
      <span className="the-world-portal-label">{t("portal.label")}</span>
      {hasAttention ? <span className="the-world-portal-attention" aria-hidden="true" /> : null}
    </button>
  );
}
