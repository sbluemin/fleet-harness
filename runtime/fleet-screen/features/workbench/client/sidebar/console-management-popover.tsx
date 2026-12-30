import { ConsoleManagementSurface } from "../../../../core/client/src/chrome/components/console-management-surface.js";
import { useSlotValue } from "../../../../core/client/src/runtime/screen-context.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { SectionMenu } from "./commodore-sidebar-sections.js";

/** 머신 하나의 관리 창. 누른 자리 옆에 선다. */
export function ConsoleManagementPopover({ store, anchor, opener, onClose }: {
  store: ServerStore; anchor: DOMRect; opener: HTMLElement; onClose: () => void;
}) {
  const label = useSlotValue(store.connection.label);
  return <SectionMenu anchor={anchor} opener={opener} label={label} focusFirst={false} onClose={onClose} dialog>
    <ConsoleManagementSurface key={store.id} store={store} onClose={onClose} />
  </SectionMenu>;
}
