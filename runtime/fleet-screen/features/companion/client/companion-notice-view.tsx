import { SwarmGlyph } from "../../objectives/client/swarm-glyph.js";
import { useEffect, useState, type CSSProperties } from "react";
import type { ConsoleLocale, Translate } from "@fleet-console/i18n";

import type { CompanionFinishedWork, CompanionNotice, CompanionNoticeKind, CompanionOverlayMarker, CompanionWorkArea } from "../shared/companion-types.js";
import type { CompanionMessageKey } from "./i18n.js";

const LIST_WIDTH_PX = 264;
const LIST_ROWS = 2;
const EDGE_MARGIN_PX = 8;
const BADGE_ROW_PX = 24;

export type CompanionNoticeBadge =
  | { readonly type: "split"; readonly kind: CompanionNoticeKind; readonly error: boolean; readonly total: number; readonly notice: CompanionNotice }
  | { readonly type: "kind"; readonly kind: CompanionNoticeKind; readonly error: boolean; readonly count: number; readonly notice: CompanionNotice }
  | { readonly type: "more"; readonly count: number; readonly notice: CompanionNotice };

/** 작은 몸에는 하나, 보통은 둘, 큰 몸에는 종류마다 하나. 급한 순서로 받은 `notices`를 그대로 따른다. */
export function noticeBadges(notices: readonly CompanionNotice[], actorSizePx: number): readonly CompanionNoticeBadge[] {
  const groups = new Map<CompanionNoticeKind, CompanionNotice[]>();
  for (const notice of notices) groups.set(notice.kind, [...(groups.get(notice.kind) ?? []), notice]);
  const kinds = [...groups].map(([kind, items]): Extract<CompanionNoticeBadge, { type: "kind" }> => ({
    type: "kind", kind, error: items.some((item) => item.tone === "error"), count: items.length, notice: items[0]!,
  }));
  const [first] = kinds;
  if (!first) return [];
  if (actorSizePx >= 80 || (actorSizePx >= 45 && kinds.length <= 2) || notices.length === 1) return kinds;
  if (actorSizePx >= 45) {
    return [first, { type: "more", count: notices.length - first.count, notice: kinds[1]!.notice }];
  }
  return [{ type: "split", kind: first.kind, error: first.error, total: notices.length, notice: first.notice }];
}

/** 제독 위에 자리가 있으면 위, 없으면 발밑. 좌우는 켜 둔 패널이 덮지 않는 폭 안쪽으로 맞춘다. */
export function computeNoticeListPosition(
  marker: Pick<CompanionOverlayMarker, "xRatio" | "yRatio" | "footYRatio">,
  workArea: Pick<CompanionWorkArea, "width" | "height">,
  openWidth: number,
  heightPx: number,
  badgesBelow: boolean,
): { readonly side: "above" | "below"; readonly left: number; readonly top: number } {
  const x = marker.xRatio * workArea.width;
  const head = marker.yRatio * workArea.height;
  const left = Math.max(EDGE_MARGIN_PX, Math.min(openWidth - LIST_WIDTH_PX - EDGE_MARGIN_PX, x - LIST_WIDTH_PX / 2));
  const above = head - (badgesBelow ? 0 : BADGE_ROW_PX) - heightPx - 4;
  if (above >= EDGE_MARGIN_PX) return { side: "above", left, top: above };
  const below = marker.footYRatio * workArea.height + (badgesBelow ? BADGE_ROW_PX : 0) + 4;
  return { side: "below", left, top: Math.max(EDGE_MARGIN_PX, Math.min(workArea.height - heightPx - EDGE_MARGIN_PX, below)) };
}

function useSecond(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function KindGlyph({ kind }: { readonly kind: CompanionNoticeKind }) {
  if (kind === "ask") return <span aria-hidden="true">?</span>;
  if (kind === "review") return <span aria-hidden="true">!</span>;
  return (
    <svg viewBox="0 0 12 12" width="10" height="10" fill="none" aria-hidden="true">
      <path d="M6 1.2L2.1 2.8v3.1c0 2.3 1.6 4.2 3.9 4.9 2.3-.7 3.9-2.6 3.9-4.9V2.8L6 1.2Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M4.3 6.1l1.2 1.2 2.3-2.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

interface NoticeViewProps {
  readonly notices: readonly CompanionNotice[];
  readonly t: Translate<CompanionMessageKey>;
  readonly onOpen: (notice: CompanionNotice) => void;
}

export function CompanionNoticeBadges({ notices, actorSizePx, t, onOpen }: NoticeViewProps & { readonly actorSizePx: number }) {
  return (
    <div className="companion-notice-badges">
      {noticeBadges(notices, actorSizePx).map((badge) => {
        const label = badge.type === "more"
          ? t("companion.notice.moreAria", { count: badge.count })
          : badge.type === "split"
            ? t("companion.notice.splitAria", { kind: t(`companion.notice.kind.${badge.kind}`), count: badge.total })
            : t("companion.notice.kindAria", { kind: t(`companion.notice.kind.${badge.kind}`), count: badge.count });
        const tone = badge.type === "more" ? "" : ` is-${badge.error ? "error" : badge.kind}`;
        return (
          <button
            key={badge.type === "more" ? "more" : badge.kind}
            type="button"
            className={`companion-notice-badge is-${badge.type}${badge.type === "split" ? "" : tone}`}
            data-companion-hit=""
            data-companion-badge={badge.type === "more" ? "more" : badge.kind}
            aria-label={label}
            onPointerDown={(event) => { if (event.button === 0) event.stopPropagation(); }}
            onClick={() => onOpen(badge.notice)}
          >
            {badge.type === "more" ? `+${badge.count}` : badge.type === "split" ? (
              <>
                <span className={`companion-notice-badge-kind${tone}`}><KindGlyph kind={badge.kind} /></span>
                <span className="companion-notice-badge-total">{t("companion.notice.count", { count: badge.total })}</span>
              </>
            ) : (
              <>
                <KindGlyph kind={badge.kind} />
                {badge.count > 1 && <span>{badge.count}</span>}
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** 급한 두 줄과 나머지 건수. 몇 건이 몰려도 높이가 같다. */
export function CompanionNoticeList({ notices, marker, workArea, openWidth, badgesBelow, locale, t, onOpen }: NoticeViewProps & {
  readonly marker: CompanionOverlayMarker;
  readonly workArea: CompanionWorkArea;
  readonly openWidth: number;
  readonly badgesBelow: boolean;
  readonly locale: ConsoleLocale;
}) {
  const rows = notices.slice(0, LIST_ROWS);
  const rest = notices[LIST_ROWS];
  const now = useSecond(rows.some((notice) => notice.expiresAt !== undefined));
  const [height, setHeight] = useState(52 + rows.length * 33 + (rest ? 20 : 0));
  const position = computeNoticeListPosition(marker, workArea, openWidth, height, badgesBelow);
  const counts = (["approval", "ask", "review"] as const)
    .map((kind) => [kind, notices.filter((notice) => notice.kind === kind).length] as const)
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => t("companion.notice.kindCount", { kind: t(`companion.notice.kind.${kind}`), count }))
    .join(" · ");
  const style: CSSProperties = {
    left: `${(position.left / workArea.width) * 100}%`,
    top: `${(position.top / workArea.height) * 100}%`,
    width: LIST_WIDTH_PX,
  };
  return (
    <div
      ref={(node) => { if (node && node.offsetHeight > 0 && node.offsetHeight !== height) setHeight(node.offsetHeight); }}
      className="companion-notice-list"
      data-companion-hit=""
      data-side={position.side}
      role="group"
      aria-label={t("companion.notice.heading", { count: notices.length })}
      lang={locale}
      style={style}
    >
      <div className="companion-notice-list-head">
        <span>{t("companion.notice.heading", { count: notices.length })}</span>
        <span>{counts}</span>
      </div>
      {rows.map((notice) => (
        <button
          key={`${notice.connectionId}:${notice.kind}:${notice.id}`}
          type="button"
          className="companion-notice-row"
          data-companion-notice={notice.id}
          title={notice.server ? `${notice.server} · ${notice.title}` : notice.title}
          onClick={() => onOpen(notice)}
        >
          {notice.server && <span className="companion-notice-tag is-server">{notice.server}</span>}
          <span className={`companion-notice-tag is-${notice.tone ?? notice.kind}`}>
            {t(notice.tone === "error" ? "companion.notice.kind.error" : `companion.notice.kind.${notice.kind}`)}
          </span>
          <span className="companion-notice-text"><SwarmGlyph language={locale} mode={notice.executionMode} />{notice.title}</span>
          {notice.expiresAt !== undefined && <span className="companion-notice-time">{formatRemaining(notice.expiresAt - now)}</span>}
        </button>
      ))}
      {rest && (
        <button type="button" className="companion-notice-more" onClick={() => onOpen(rest)}>
          {t("companion.notice.more", { count: notices.length - rows.length })}
        </button>
      )}
    </div>
  );
}

function FinishedGlyph({ failed }: { readonly failed: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={failed ? "M12 5v8M12 18.5v.1" : "M5 12.5l4.5 4.5L19 7.5"} />
    </svg>
  );
}

/** 막 끝난 일의 이름과 결과. 좌우로 잘리지 않게 작업 영역 안쪽으로 민다. */
export function CompanionFinishedText({ work, locale, centerPx, openWidth, t, onOpen, onSeen }: {
  readonly locale: ConsoleLocale;
  readonly work: CompanionFinishedWork;
  /** 가운데로 맞출 때의 중심. 이미 가장자리에 붙였으면 null. */
  readonly centerPx: number | null;
  readonly openWidth: number;
  readonly t: Translate<CompanionMessageKey>;
  readonly onOpen: () => void;
  readonly onSeen: () => void;
}) {
  return (
    <button
      type="button"
      className={`companion-overlay-nametag companion-finished${work.failed ? " is-failed" : ""}`}
      data-companion-hit=""
      data-companion-finished={work.id}
      style={centerPx === null ? undefined : {
        transform: `translateX(clamp(${EDGE_MARGIN_PX - centerPx}px + 50%, 0px, ${openWidth - EDGE_MARGIN_PX - centerPx}px - 50%))`,
      }}
      onPointerEnter={onSeen}
      onPointerDown={(event) => { if (event.button === 0) event.stopPropagation(); }}
      onClick={onOpen}
    >
      <FinishedGlyph failed={work.failed} />
      <span className="companion-finished-line"><SwarmGlyph language={locale} mode={work.executionMode} />{work.title}</span>
      <span className="companion-finished-state">{t(work.failed ? "companion.finished.failed" : "companion.finished.done")}</span>
      {work.result && <span className="companion-finished-line companion-finished-result">{work.result}</span>}
    </button>
  );
}

/** 이름과 결과가 지나간 뒤 남는 표시. 몇 건이 끝나도 하나이고 세지 않는다. */
export function CompanionFinishedMark({ t, onOpen }: { readonly t: Translate<CompanionMessageKey>; readonly onOpen: () => void }) {
  return (
    <button
      type="button"
      className="companion-overlay-nametag companion-finished-mark"
      data-companion-hit=""
      data-companion-finished-mark=""
      aria-label={t("companion.finished.openAria")}
      onPointerDown={(event) => { if (event.button === 0) event.stopPropagation(); }}
      onClick={onOpen}
    >
      <FinishedGlyph failed={false} />
    </button>
  );
}

function formatRemaining(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
