import type { PointerEvent as ReactPointerEvent } from "react";
import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { TheaterSectionHeader } from "../../commodore/client/theaters/theater-section-header.js";
import { useFleetFeedGlance, useFleetFeedUnread } from "./feed-reads.js";
import { FleetFeedGlyph, fleetFeedName } from "./identity.js";
import { feedText } from "./i18n.js";
import { FLEET_FEED_ROW } from "./sidebar-place.js";
import "./fleet-feed.css";

const keep = (value: string): string => value;
const nothing = (): void => undefined;

/** 왼쪽 상대 목록의 전체 채팅. 다른 대화의 줄과 같은 카드이고, 얼굴 대신 그림이 선다. */
export function FleetFeedSidebarRow({ current, onOpen, dragging, dragOffsetY, dropBefore, dropAfter, onPointerDragStart }: {
  readonly current: boolean;
  readonly onOpen: () => void;
  readonly dragging: boolean;
  readonly dragOffsetY: number;
  readonly dropBefore: boolean;
  readonly dropAfter: boolean;
  readonly onPointerDragStart: (event: ReactPointerEvent<HTMLDivElement>) => void;
}) {
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  const name = fleetFeedName(language);
  const glance = useFleetFeedGlance();
  const fresh = useFleetFeedUnread() && !current;
  return (
    <li
      className={`side-bar-theater-section${current ? " side-bar-theater-section--active" : ""}${dropBefore ? " side-bar-theater-section--drop-before" : ""}${dropAfter ? " side-bar-theater-section--drop-after" : ""}`}
      data-theater-id={FLEET_FEED_ROW}
      data-testid="sidebar-fleet-feed"
    >
      <TheaterSectionHeader
        theater={{ id: FLEET_FEED_ROW, label: name, createdAt: "", lastOpenedAt: "", activeAdmiralCount: 0 }}
        active={current} selectedOverride={current} lastResponse={glance ? `${glance.name}: ${glance.text}` : feedText(language)("hint")}
        titleOverride={name} showStatusLiveTick={false} liveOverride={false} dragging={dragging} dropTarget={dropBefore} dragOffsetY={dragOffsetY} menuTarget={false}
        editingAlias={false} clampAlias={keep} onStartAliasEdit={nothing} onFinishAliasEdit={nothing}
        onOpenInbox={onOpen} onContextMenu={nothing} onPointerDragStart={onPointerDragStart}
        accessory={fresh ? <span className="fleet-feed-dot" role="img" aria-label={feedText(language)("newWords", { name })} /> : null}
        avatarOverride={<span className="side-bar-theater-anchor is-avatar fleet-feed-row-mark" aria-hidden="true"><FleetFeedGlyph size={19} /></span>}
      />
    </li>
  );
}
