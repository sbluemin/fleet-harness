import { useCallback, useEffect, useMemo, useState } from "react";
import { useConsoleAreaRect } from "@fleet-console/ui/console-area";

import type { CompanionWorkArea } from "../../../../features/companion/shared/companion-types.js";
import { closeCommandBoard, openCommandBoard, useCommandBoardOpen } from "../../../../features/workspace/client/command-board/command-board-store.js";
import { CommandBoardGlyph } from "../../../../features/workspace/client/components/command-board-glyph.js";
import { useConsoleLocale, useT } from "../i18n/index.js";
import { shortcutCommandLabel, useShortcutOverrides } from "../integration/shortcut-bindings.js";
import { useScreenStorage } from "../runtime/screen-context.js";
import { CONSOLE_ADMIRAL_KEY } from "../runtime/screen-storage.js";
import type { ServerStore } from "../runtime/server-store.js";
import type { ConsoleAdmiralUi } from "./console-admiral-layer.js";
import { readConsoleAdmiralMemory, rememberConsoleAdmiral } from "./console-admiral-memory.js";
import { ConsoleAdmiralPopover } from "./console-admiral-popover.js";
import { returnToWorldFromFlow } from "./flow-world-return.js";
import type { AdmiralTalkStore } from "./companion-chat-target.js";
import "./console-admiral.css";

const ignoreBounds = (): void => undefined;

/** 제독이 없는 서버의 플로우. 제독이 서던 자리의 단추로 열고, 창에는 플로우만 선다. */
export default function ConsoleFlowDoor({ server, store, ui }: {
  readonly server: ServerStore;
  readonly store: AdmiralTalkStore<{ readonly hidden: boolean }>;
  readonly ui: ConsoleAdmiralUi;
}) {
  const t = useT();
  useShortcutOverrides();
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  const storage = useScreenStorage();
  const [memory] = useState(() => readConsoleAdmiralMemory(storage.device.get(CONSOLE_ADMIRAL_KEY)));
  const { width, height } = useConsoleAreaRect();
  const area = useMemo<CompanionWorkArea>(() => ({ x: 0, y: 0, width, height, scaleFactor: window.devicePixelRatio || 1 }), [height, width]);
  const shown = useCommandBoardOpen() && ui.form === "chat";
  const close = useCallback(() => {
    closeCommandBoard(server);
    store.send({ type: "close" });
    returnToWorldFromFlow();
  }, [server, store]);
  // 돌아갈 대화가 없으므로 플로우가 접히면 창도 닫힌다.
  useEffect(() => { if (!shown && store.get().form !== "away") close(); }, [close, shown, store]);

  if (width <= 0 || height <= 0) return null;
  const label = `${t("palette.openCommandBoard")} (${shortcutCommandLabel("console.command-board")})`;
  return (
    <div className="console-admiral-layer">
      {shown ? (
        <ConsoleAdmiralPopover
          server={server}
          talk={ui}
          onTalk={store.send}
          onQuickBounds={ignoreBounds}
          language={language}
          theWorld={null}
          area={area}
          anchor={null}
          initialSize={memory.chatSize}
          initialPosition={memory.chatPosition}
          onPlaced={(placed) => rememberConsoleAdmiral(storage, placed)}
          onClose={close}
        />
      ) : (
        <button type="button" className="console-flow-door" aria-label={label} title={label} data-testid="console-flow-door" onClick={() => openCommandBoard()}>
          <CommandBoardGlyph size={18} />
        </button>
      )}
    </div>
  );
}
