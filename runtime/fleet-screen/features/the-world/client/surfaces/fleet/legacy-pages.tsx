import type { ComponentProps } from "react";

import { KitPage } from "../kit/world-kit.js";
import { WorldGazette } from "../world-gazette.js";
import { WorldMailbox } from "../world-mailbox.js";
import { WorldMemoryArchiveContent } from "../world-memory-archive.js";
import { WorldRoutineBoardModal } from "../world-routine-board.js";

/**
 * 새 화면 넷이 들어올 때까지 지금 창을 그대로 연다.
 * `fleet-window.tsx`가 네 화면을 꽂으면 이 파일은 통째로 지운다.
 */
export const WorldRoutinePage = WorldRoutineBoardModal;
export const WorldGazettePage = WorldGazette;
export const WorldMailPage = (props: Omit<ComponentProps<typeof WorldMailbox>, "open">) => <WorldMailbox open {...props} />;
export const WorldMemoryPage = (props: ComponentProps<typeof WorldMemoryArchiveContent>) => (
  <KitPage>
    <div className="twk-body twk-scroll">
      <WorldMemoryArchiveContent {...props} />
    </div>
  </KitPage>
);
