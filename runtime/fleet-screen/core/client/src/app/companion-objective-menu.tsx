import { useEffect } from "react";

import { CommanderRowMenuLayer } from "../../../../features/workspace/client/commander-tab/commander-row-menu.js";
import { closeCommanderRowMenu } from "../../../../features/workspace/client/sidebar/commander-row-menu-store.js";
import { ToastHost } from "../chrome/components/toast.js";
import { archiveObjectiveFromUi } from "../integration/objective-actions.js";
import { matchesShortcutCommand } from "../integration/shortcut-bindings.js";
import type { ServerStore } from "../runtime/server-store.js";
import { UndoNoticeToast, UndoToast, useUndoLastClose } from "./undo-last-close.js";

/** 목표 줄의 우클릭 메뉴와 보관 되돌리기. 콘솔에서는 가운데 화면이 같은 것을 세운다. */
export function CompanionObjectiveMenu({ server, open, onOpenObjective, onOpenArchive }: {
  readonly server: ServerStore;
  readonly open: boolean;
  readonly onOpenObjective: (commodoreId: string, objectiveId: string) => void;
  readonly onOpenArchive: () => void;
}) {
  const undoLast = useUndoLastClose(server);
  const { canUndo, enqueueArchive, undo } = undoLast;
  // 창이 닫히거나 서버가 바뀌면 옛 목표를 가리키는 메뉴를 남기지 않는다.
  useEffect(() => closeCommanderRowMenu, [open, server]);
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || !matchesShortcutCommand(event, "console.undo-close") || !canUndo()) return;
      // 쓰던 글의 되돌리기를 가로채지 않는다.
      if (document.activeElement?.matches("input, textarea, [contenteditable='true']")) return;
      event.preventDefault();
      undo();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canUndo, open, undo]);
  if (!open) return null;
  return (
    <>
      <CommanderRowMenuLayer
        onArchiveObjective={(objectiveId) => {
          void archiveObjectiveFromUi(objectiveId).then((outcome) => { if (outcome) enqueueArchive(outcome); });
        }}
        onOpenObjective={onOpenObjective}
      />
      <ToastHost>
        <UndoToast undo={undoLast} onOpenArchive={onOpenArchive} />
        <UndoNoticeToast undo={undoLast} />
      </ToastHost>
    </>
  );
}
