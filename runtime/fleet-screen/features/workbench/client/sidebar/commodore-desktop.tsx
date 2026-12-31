import { useEffect } from "react";
import { plainRowId } from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";
import type { DesktopOutCommodore } from "../../../../slots/index.js";
import { useT } from "../../../../core/client/src/i18n/index.js";
import { useOptionalScreenSlots, useOptionalSlotValue } from "../../../../core/client/src/runtime/screen-context.js";
import { MenuItem } from "./commodore-sidebar-sections.js";
import "./commodore-desktop.css";

/** 사령관과 단체방을 바탕화면에 꺼내고 돌려보내는 사이드바 쪽. `commodoreId`는 줄의 이름이라 단체방이면 `taskforce:`가 붙는다. 데스크톱 앱이 아니면 아무것도 서지 않는다. */

const NONE: readonly DesktopOutCommodore[] = [];
const seatKey = (connectionId: string, commodoreId: string): string => `${connectionId}/${commodoreId}`;

export function useOutCommodores(): readonly DesktopOutCommodore[] {
  return useOptionalSlotValue(useOptionalScreenSlots()?.shell.companion?.outCommodores ?? null, NONE);
}

/** 행에 다는 표식. 뛰는 자리를 재고, 나가 있는 동안 아바타를 흐리게 남긴다. */
export function desktopSeatProps(out: readonly DesktopOutCommodore[], connectionId: string | null, commodoreId: string) {
  if (connectionId === null) return {};
  const away = out.some((item) => item.away && item.connectionId === connectionId && item.commodoreId === commodoreId);
  return { "data-out-seat": seatKey(connectionId, commodoreId), ...(away ? { "data-out-away": "" } : {}) };
}

export function useDesktopSeat(connectionId: string | null, commodoreId: string) {
  return desktopSeatProps(useOutCommodores(), connectionId, commodoreId);
}

/** 사이드바 아바타의 발 중앙과 크기. 접혔거나 스크롤로 가려졌으면 없다. */
function readSeat(connectionId: string, commodoreId: string) {
  const avatar = document.querySelector(`[data-out-seat="${CSS.escape(seatKey(connectionId, commodoreId))}"] .side-bar-theater-anchor`);
  const rect = avatar?.getBoundingClientRect();
  if (!avatar || !rect?.width || !rect.height) return undefined;
  const x = rect.left + rect.width / 2;
  const list = avatar.closest("ol.objective-records-side-bar-chips")?.getBoundingClientRect();
  if (list && (rect.top < list.top - 1 || rect.bottom > list.bottom + 1)) return undefined;
  return { x, y: rect.bottom, size: rect.width };
}

export function CommodoreDesktopItem({ connectionId, commodoreId, onClose }: {
  readonly connectionId: string | null;
  readonly commodoreId: string;
  readonly onClose: () => void;
}) {
  const t = useT();
  const companion = useOptionalScreenSlots()?.shell.companion;
  const out = useOutCommodores();
  const isRoom = (id: string): boolean => plainRowId(id) !== id;
  // 단체방은 몸이 없어 수를 세지 않는다.
  const limit = isRoom(commodoreId) ? Infinity : companion?.outCommodoreLimit ?? Infinity;
  const count = out.filter((item) => !isRoom(item.commodoreId)).length;
  const isOut = out.some((item) => item.connectionId === connectionId && item.commodoreId === commodoreId);
  const setOut = companion?.setCommodoreOut;
  if (!setOut || connectionId === null) return null;
  return (
    <>
      <MenuItem
        icon={<DesktopIcon back={isOut} />}
        {...(!isOut && count >= limit ? { disabled: true, title: t("sidebar.commodore.takeOutLimit", { count: limit }) } : {})}
        onClick={() => {
          onClose();
          const seat = readSeat(connectionId, commodoreId);
          setOut({ connectionId, commodoreId, out: !isOut, ...(seat ? { seat } : {}) });
        }}
      >
        {t(isOut ? "sidebar.commodore.sendBack" : "sidebar.commodore.takeOut")}
      </MenuItem>
      <div className="theater-menu-divider" aria-hidden="true" />
    </>
  );
}

/** 바탕화면의 메뉴에서 돌려보낸 사령관이 뛰어들 자리를 알려 준다. */
export function useCommodoreRecall(): void {
  const companion = useOptionalScreenSlots()?.shell.companion;
  useEffect(() => companion?.onCommodoreRecalled?.((connectionId, commodoreId) => {
    const seat = readSeat(connectionId, commodoreId);
    companion.setCommodoreOut?.({ connectionId, commodoreId, out: false, ...(seat ? { seat } : {}) });
  }), [companion]);
}

function DesktopIcon({ back }: { readonly back: boolean }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 9.5v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-7a1 1 0 0 0-1-1h-3" />
      <path d={back ? "M8.5 8.5 3 3m0 3.6V3h3.6" : "M3 3l5.5 5.5m0-3.6v3.6H4.9"} />
    </svg>
  );
}
