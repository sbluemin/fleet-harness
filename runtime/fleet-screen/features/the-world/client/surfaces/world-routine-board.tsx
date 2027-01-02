import { memo } from "react";

import { getWorldT } from "../i18n/index.js";
import { WorldRoutinePage, type WorldRoutinePageProps } from "./fleet/routine-page.js";
import { KitWindow } from "./kit/world-kit.js";

/** 함대 창이 들어오면 사라지는 껍데기. */
export const WorldRoutineBoardModal = memo(function WorldRoutineBoardModal(props: WorldRoutinePageProps) {
  const t = getWorldT(props.locale);
  const title = t("theWorld.routines.title");
  return (
    <KitWindow title={title} sections={[{ id: "routine", icon: "routine", label: title, hue: 145 }]} current="routine" onSelect={() => {}} onClose={props.onClose} closeLabel={t("theWorld.panel.closeAria")} escape="blur-controls">
      <WorldRoutinePage {...props} />
    </KitWindow>
  );
});
