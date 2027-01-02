import { useEffect, useSyncExternalStore } from "react";
import { FLEET_FEED_ROW_ID, plainRowId } from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";

import { subscribeTaskforces } from "../../../../features/commodore/client/taskforce/state.js";
import { useFleetFeedUnread } from "../../../../features/fleet-feed/client/feed-reads.js";
import { useOutCommodores } from "../../../../features/workbench/client/sidebar/commodore-desktop.js";
import { fleetTaskforces } from "../integration/fleet-read.js";
import { useFleetLead } from "../runtime/fleet.js";
import { useOptionalScreenSlots } from "../runtime/screen-context.js";
import { unreadTaskforces } from "./companion-partners.js";

/**
 * 바탕화면에 꺼낸 단체방과 전체 채팅에 읽지 않은 답이 있는지 알린다. 사이드바가 세는 것과 같아 콘솔에서 읽어도, 옆 패널에서 읽어도 함께 사라진다.
 * 목록이 없는 방은 읽었는지 모르므로 앞서 알린 대로 둔다.
 */
export function DesktopRoomUnread() {
  const companion = useOptionalScreenSlots()?.shell.companion;
  const out = useOutCommodores();
  const rooms = fleetTaskforces.use();
  const unread = useSyncExternalStore(subscribeTaskforces, unreadTaskforces, unreadTaskforces);
  useEffect(() => {
    const waiting = new Set(unread.split(","));
    for (const { connectionId, commodoreId } of out) {
      const id = plainRowId(commodoreId);
      if (id === commodoreId || !rooms.some(({ item }) => item.id === id)) continue;
      companion?.reportUnread?.({ connectionId, commodoreId, unread: waiting.has(id) });
    }
  }, [companion, out, rooms, unread]);
  const lead = useFleetLead()?.id;
  const feed = useFleetFeedUnread();
  useEffect(() => {
    if (lead !== undefined) companion?.reportUnread?.({ connectionId: lead, commodoreId: FLEET_FEED_ROW_ID, unread: feed });
  }, [companion, feed, lead]);
  return null;
}
