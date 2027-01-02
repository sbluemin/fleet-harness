import { memo } from "react";
import { createPortal } from "react-dom";

import { getWorldT } from "../i18n/index.js";
import { closeWarRoom } from "../world-store.js";
import { WorldMemoryPage, type WorldMemoryPageProps } from "./fleet/memory-page.js";
import { KitWindow } from "./kit/world-kit.js";

/** 함대 창이 들어오면 사라지는 껍데기. 지금은 상황실의 탭이 열어, 그 창 위에 따로 띄운다. */
export const WorldMemoryArchiveContent = memo(function WorldMemoryArchiveContent(props: WorldMemoryPageProps) {
  const t = getWorldT(props.locale);
  const title = t("theWorld.warRoom.topTabMemory");
  return createPortal(
    <KitWindow title={title} sections={[{ id: "memory", icon: "memory", label: title, hue: 278 }]} current="memory" onSelect={() => {}} onClose={closeWarRoom} closeLabel={t("theWorld.panel.closeAria")} escape="blur-controls">
      <WorldMemoryPage {...props} />
    </KitWindow>,
    document.querySelector(".the-world-root") ?? document.body,
  );
});
